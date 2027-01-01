<template>
    <div class="chat-container">
        <div class="chat-header">
            <span class="chat-title">
                <span
                    class="chat-title-icon"
                    aria-hidden="true"
                >
                    <bot-icon
                        :size="17"
                        :stroke-width="2"
                    />
                </span>
                <span class="chat-title-text">{{ t('chat.title') }}</span>
            </span>
            <div class="header-controls">
                <button
                    class="icon-btn"
                    type="button"
                    :title="t('chat.newSession')"
                    @click="createNewSession"
                >
                    <SquarePen :size="18" />
                </button>
                <button
                    class="icon-btn sessions-btn"
                    type="button"
                    data-session-toggle="true"
                    :class="{ active: showSessions }"
                    :title="t('chat.sessionsTitle')"
                    @click="toggleSessions"
                >
                    <History :size="18" />
                    <span
                        v-if="session.sessions.value.length > 1"
                        class="session-count-dot"
                    >{{ session.sessions.value.length }}</span>
                </button>
                <button
                    class="icon-btn"
                    type="button"
                    :class="{ active: showUserConfig }"
                    :title="t('chat.myAgentConfig')"
                    @click="toggleUserConfig"
                >
                    <Settings :size="18" />
                </button>
                <div
                    ref="moreMenuRef"
                    class="more-menu-wrap"
                >
                    <button
                        class="icon-btn"
                        type="button"
                        :class="{ active: showMoreMenu }"
                        aria-haspopup="menu"
                        :aria-expanded="showMoreMenu ? 'true' : 'false'"
                        :aria-label="t('chat.moreActions')"
                        :title="t('chat.moreActions')"
                        @click="toggleMoreMenu"
                    >
                        <MoreHorizontal :size="18" />
                    </button>
                    <div
                        v-if="showMoreMenu"
                        class="more-menu"
                        role="menu"
                    >
                        <button
                            class="more-menu-item"
                            type="button"
                            role="menuitem"
                            @click="handleExportFromMenu"
                        >
                            <Download :size="15" />
                            <span>{{ t('chat.exportMarkdown') }}</span>
                        </button>
                        <button
                            class="more-menu-item danger"
                            :class="{ 'is-armed': clearConfirmArmed }"
                            type="button"
                            role="menuitem"
                            @click="handleClearFromMenu"
                        >
                            <Trash2 :size="15" />
                            <span>{{ clearConfirmArmed ? t('chat.clearConfirmHint') : t('chat.clearHistory') }}</span>
                        </button>
                    </div>
                </div>
                <button
                    class="icon-btn"
                    type="button"
                    :title="t('chat.exitAI')"
                    @click="emit('close-chat')"
                >
                    <X :size="18" />
                </button>
            </div>
        </div>

        <!-- 历史会话抽屉 -->
        <ChatSessionDrawer
            :open="showSessions"
            :sessions="session.sessions.value"
            :active-session-id="session.activeSessionId.value"
            :disabled="false"
            @close="showSessions = false"
            @create="createNewSession"
            @switch="switchSession"
            @rename="renameSession"
            @delete="deleteSession"
        />

        <!-- 服务状态与模式工具条：独立于 scroll-top-section 之外，避免模式菜单被 overflow-y 裁剪 -->
        <ChatServiceStatus
            :config="config"
            @open-config="handleOpenConfig"
        />

        <!-- 可滚动配置面板：仅展开时占位 -->
        <div
            v-if="showUserConfig"
            class="scroll-top-section"
        >
            <ChatConfigPanel />
        </div>

        <!-- 消息列表（全宽排版 / 思考计时 / 折叠工具卡 / 编辑重发 / 重试） -->
        <ChatMessageList
            ref="messageListRef"
            :messages="session.messages.value"
            :is-loading="isLoading"
            @suggest="handleSuggest"
            @regenerate="handleRegenerate"
            @edit-resend="handleEditResend"
            @retry="handleRetry"
            @switch-and-retry="handleSwitchAndRetry"
            @open-config="handleOpenConfig"
        />

        <!-- 浮动输入栏（自适应高度 / 地图上下文胶囊 / 字数 / 停止生成） -->
        <ChatInputBar
            v-model="inputMessage"
            :placeholder="inputPlaceholder"
            :disabled="sendDisabled"
            :is-loading="isLoading"
            :map-context-label="mapContextBadge"
            @send="sendMessage"
            @stop="stopGeneration"
            @quick-command="handleQuickCommand"
            @skill-prompt="handleSuggest"
        />
    </div>
</template>

<script lang="ts" src="./ChatPanelContent.ts"></script>

<style scoped>
.chat-container {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    /* 保留系统 UI 字体栈：Windows 下英文/数字走 Segoe UI、中文回退 Microsoft YaHei UI，
       避免 --font-base 将英文与坐标数字也强制落入 Microsoft YaHei */
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    background-color: var(--bg-primary);
}

.chat-header {
    position: relative;
    background: var(--bg-primary);
    color: var(--text-primary);
    padding: 8px 10px 8px 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    z-index: var(--z-local-header);
}

.chat-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
}

.chat-title-icon {
    width: 26px;
    height: 26px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.12);
    flex-shrink: 0;
}

.chat-title-text {
    font-weight: 700;
    font-size: 14px;
    letter-spacing: -0.01em;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.header-controls {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
}

.header-controls .icon-btn {
    position: relative;
    background: transparent;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background-color 0.15s, color 0.15s;
}

.header-controls .icon-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.header-controls .icon-btn.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.more-menu-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
}

.more-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: var(--z-local-menu);
    min-width: 168px;
    padding: 5px;
    border-radius: 12px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    background: var(--bg-primary);
    box-shadow: var(--shadow-float);
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.more-menu-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 8px 10px;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--text-primary);
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.14s, color 0.14s;
}

.more-menu-item:hover {
    background: var(--bg-secondary);
}

.more-menu-item.danger {
    color: var(--danger-dark);
}

.more-menu-item.danger:hover,
.more-menu-item.danger.is-armed {
    background: rgba(var(--danger-rgb), 0.1);
    color: var(--danger-dark);
}

.more-menu-item.danger.is-armed {
    font-weight: 600;
}

.session-count-dot {
    position: absolute;
    top: 2px;
    right: 2px;
    min-width: 13px;
    height: 13px;
    padding: 0 3px;
    border-radius: 999px;
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-size: 9px;
    font-weight: 700;
    line-height: 13px;
    text-align: center;
    pointer-events: none;
    font-variant-numeric: tabular-nums;
}

/* 配置面板的可滚动包裹层 */
.scroll-top-section {
    flex: 0 1 auto;
    min-height: 0;
    max-height: 58%;
    overflow-y: auto;
    overscroll-behavior: contain;
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    background: var(--bg-secondary);
}

@media (max-width: 700px) {
    .chat-header {
        padding: 6px 8px 6px 12px;
    }

    .header-controls {
        gap: 1px;
    }

    .header-controls .icon-btn {
        width: 34px;
        height: 34px;
        border-radius: 9px;
    }
}

@media (pointer: coarse) {
    .header-controls .icon-btn {
        width: 40px;
        height: 40px;
    }

    .more-menu-item {
        min-height: 42px;
        padding: 9px 12px;
    }
}
</style>
