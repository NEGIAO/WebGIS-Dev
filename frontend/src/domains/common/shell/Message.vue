<!-- eslint-disable vue/no-v-html -->
<template>
    <div
        class="message-host"
        :class="[`message-host-${position}`, { 'is-below-topbar': isBelowTopBar }]"
        :style="cssVars"
        role="status"
        aria-live="polite"
    >
        <TransitionGroup
            name="toast"
            tag="div"
            class="toast-list"
            :class="{ 'toast-list-empty': messages.length === 0 && queued.length === 0 }"
            @mouseenter="pauseAllTimers"
            @mouseleave="resumeAllTimers"
        >
            <div
                v-for="(item, index) in messages"
                :key="item.id"
                class="toast-item"
                :style="{ '--i': index }"
                :class="[
                    `toast-${resolveVisualType(item.type)}`,
                    { 'toast-soup': item.type === 'soup' },
                    { 'toast-has-actions': hasActions(item) },
                    {
                        clickable: item.closable !== false,
                        'toast-item-collapsing': isCollapsing(item.id),
                    },
                ]"
                @click="handleItemClick(item, $event)"
            >
                <div class="toast-icon-wrap">
                    <div class="toast-icon">
                        <CheckCircle v-if="item.type === 'success'" :size="16" />
                        <AlertTriangle v-else-if="item.type === 'warning'" :size="16" />
                        <Soup v-else-if="item.type === 'soup'" :size="16" />
                        <Info v-else-if="item.type === 'error'" :size="16" />
                        <Info v-else :size="16" />
                    </div>
                    <span
                        v-if="(item._dedupCount || 0) > 1"
                        class="toast-count"
                    >×{{ item._dedupCount > 99 ? '99+' : item._dedupCount }}</span>
                </div>
                <div class="toast-content">
                    <div
                        v-if="shouldShowTitle(item)"
                        class="toast-title"
                    >
                        {{ getTypeTitle(item.type) }}
                    </div>
                    <div
                        class="toast-text"
                        v-html="formatTextWithFonts(item.text)"
                    ></div>
                    <div
                        v-if="hasActions(item)"
                        class="toast-actions"
                        @click.stop
                    >
                        <button
                            v-for="(action, actionIdx) in item.actions"
                            :key="`${item.id}_action_${actionIdx}`"
                            type="button"
                            class="toast-action-btn"
                            :class="{ 'is-primary': action.primary }"
                            @click.stop="handleActionClick(item, action)"
                        >
                            {{ formatActionLabel(item, action) }}
                        </button>
                    </div>
                </div>
                <button
                    v-if="item.closable !== false"
                    type="button"
                    class="toast-close"
                    :aria-label="t('common.close')"
                    @click.stop="handleCloseButtonClick(item.id)"
                >
                    ×
                </button>
                <div
                    v-if="(item._lifeMs || 0) > 0"
                    class="toast-progress"
                >
                    <i
                        :key="`bar_${item.id}_${item._dedupCount || 0}`"
                        class="toast-progress-bar"
                        :style="{ animationDuration: `${item._lifeMs}ms` }"
                    ></i>
                </div>
            </div>
            <div
                v-if="queued.length > 0"
                key="__queue_hint__"
                class="toast-queue-hint"
            >
                {{ t('message.queueMore', { count: queued.length }) }}
            </div>
        </TransitionGroup>
    </div>
</template>

<script lang="ts" src="./Message.ts"></script>

<style scoped>
.message-host {
    position: fixed;
    z-index: var(--z-toast);
    pointer-events: none;
    width: min(500px, calc(100vw - 24px));
    --island-spring-bouncy: cubic-bezier(0.34, 1.56, 0.64, 1);
    --island-spring-stable: cubic-bezier(0.2, 0, 0, 1);
    --island-ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);
}

.message-host-top-center {
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    transition: top 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

/* 组件默认 position 的兜底样式（此前缺失：fixed 无偏移时位置未定义） */
.message-host-top-right {
    top: 16px;
    right: 16px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    transition: top 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

/* 地图页挂载 TopBar 且全站琴音播放器存在时下移，避开顶栏内嵌播放器；未开启音乐时回到原位 */
.message-host-top-center.is-below-topbar,
.message-host-top-right.is-below-topbar {
    top: 72px;
}

@media (max-width: 768px) {
    .message-host-top-center.is-below-topbar,
    .message-host-top-right.is-below-topbar {
        top: 68px;
    }
}

@media (prefers-reduced-motion: reduce) {
    .message-host-top-center,
    .message-host-top-right {
        transition: none;
    }
}

.toast-list {
    display: flex;
    flex-direction: column;
    gap: 0;
    border-radius: 36px;
    overflow: hidden;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.24);
    /* 28→20px：首屏 burst 多条同时进出时模糊面积大，减负后观感几乎无差 */
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: var(--toast-surface);
    max-width: 100%;
    /* 空态切换只改这四项；显式声明避免全属性过渡牵动布局属性。
       容器反复挂载，150ms ease-out 比 400ms 回弹更少注意力成本。 */
    transition:
        background-color 0.15s ease-out,
        border-color 0.15s ease-out,
        box-shadow 0.15s ease-out,
        backdrop-filter 0.15s ease-out;
}

/* 空态（所有 toast 已离场）：岛体背景/边框/阴影收敛为 0，避免零内容时
   黑底 + 边框 + blur 塌缩成顶部中央一个 1px 黑点（全页面可见的残留）。
   保留 DOM 与 TransitionGroup 结构，最后一条 toast 的 leave 动画完整播放。 */
.toast-list-empty {
    background: transparent;
    border-color: transparent;
    box-shadow: none;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
}

.toast-item {
    pointer-events: auto;
    position: relative;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px 20px 16px;
    color: var(--text-on-brand);
    cursor: default;
    user-select: none;
    transform-origin: center top;
    max-height: 150px;
    box-sizing: border-box;
    background-color: transparent;
}

/* will-change 只在进出场期间挂载：常规态不占用合成层，
   且只保留 GPU 可合成的 transform / opacity。 */
.toast-item.toast-enter-active,
.toast-item.toast-leave-active {
    will-change: transform, opacity;
}

/* Internal borders for segmented look when multiple messages */
.toast-item:not(:last-child) {
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.toast-item.clickable {
    cursor: pointer;

    transition: background-color 0.2s;
}

.toast-item.clickable:hover {
    background-color: rgba(255, 255, 255, 0.12);
}

.toast-item.clickable:active {
    background-color: rgba(255, 255, 255, 0.06);
}

/* Icons styling */
.toast-icon-wrap {
    position: relative;
    flex-shrink: 0;
}

.toast-icon {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    font-weight: bold;
}

/* 防抖合并计数徽标：替代旧的"（共N条）"文本改写 */
.toast-count {
    position: absolute;
    top: -7px;
    right: -10px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.92);
    color: var(--toast-ink);
    font-size: 10px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
    box-sizing: border-box;
    border: 2px solid var(--toast-surface);
    font-family: 'SF Pro Text', 'Segoe UI', Arial, sans-serif;
}

.toast-success .toast-icon {
    background: var(--success);
    color: var(--toast-ink);
}

.toast-error .toast-icon {
    background: var(--danger);
    color: var(--text-on-brand);
}

.toast-warning .toast-icon {
    background: var(--warning);
    color: var(--toast-ink);
}

.toast-info .toast-icon {
    background: var(--info);
    color: var(--text-on-brand);
}

.toast-content {
    min-width: 0;
    flex: 1;
}

.toast-title {
    /* 标题为中文（成功/错误/警告/提示），补中文字体栈避免 Cinzel 拉丁衬线下的不可控回退 */
    font-family: 'Cinzel', 'Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', 'Times New Roman', serif;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.02em;
    margin-bottom: 2px;
}

.toast-text {
    font-size: 14px;
    font-family: 'Cinzel', 'Times New Roman', serif;
    line-height: 1.4;
    color: rgba(255, 255, 255, 0.7);
    word-break: break-word;
    white-space: pre-wrap;
    overflow-wrap: break-word;
}

/* 中文字体 - 使用思源黑体或微软雅黑等衬线字体 */
.toast-text-zh {
    font-family: 'Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', sans-serif;
    font-weight: 800;
    letter-spacing: 0.02em;
}

/* 英文字体 - 使用更现代的无衬线字体 */
.toast-text-en {
    font-family: 'SF Pro Text', 'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif;
    font-weight: 500;
    letter-spacing: -0.01em;
}

.toast-item.toast-has-actions {
    max-height: 220px;
}

.toast-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding-top: 10px;
}

.toast-action-btn {
    min-height: 30px;
    padding: 0 12px;
    border: 0;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.14);
    color: var(--text-on-brand);
    font-family: 'Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', sans-serif;
    font-size: 12.5px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    transition:
        background-color 0.18s ease,
        transform 0.14s ease,
        box-shadow 0.18s ease;
}

.toast-action-btn:hover {
    background: rgba(255, 255, 255, 0.24);
}

.toast-action-btn:active {
    transform: scale(0.97);
}

.toast-action-btn:focus-visible {
    outline: 2px solid var(--brand-primary-light);
    outline-offset: 2px;
}

.toast-action-btn.is-primary {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    box-shadow: 0 2px 10px rgba(var(--brand-primary-rgb), 0.42);
}

.toast-action-btn.is-primary:hover {
    background: linear-gradient(135deg, var(--brand-primary-light), var(--brand-primary));
    box-shadow: 0 4px 14px rgba(var(--brand-primary-rgb), 0.52);
}

@media (pointer: coarse) {
    .toast-action-btn {
        min-height: 40px;
        padding: 0 16px;
        font-size: 13.5px;
    }

    .toast-close {
        width: 40px;
        height: 40px;
    }
}

.toast-close {
    border: none;
    background: rgba(255, 255, 255, 0.1);
    color: rgba(255, 255, 255, 0.6);
    width: 24px;
    height: 24px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    cursor: pointer;
    transition:
        background-color 0.2s ease,
        color 0.2s ease;
    margin-left: auto;
}

.toast-close:hover {
    background: rgba(255, 255, 255, 0.25);
    color: var(--text-on-brand);
}

/* 自动关闭进度条：时长 = 实际调度寿命(_lifeMs，含错峰偏移)，与计时器严格同相位；
   整岛悬停时随计时器一起冻结（play-state 联动 .toast-list:hover） */
.toast-progress {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: 6px;
    height: 2px;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
    pointer-events: none;
}

.toast-progress-bar {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    transform-origin: left center;
    background: rgba(255, 255, 255, 0.35);
    animation: toast-life linear forwards;
}

.toast-success .toast-progress-bar { background: var(--success); opacity: 0.55; }
.toast-error .toast-progress-bar { background: var(--danger); opacity: 0.65; }
.toast-warning .toast-progress-bar { background: var(--warning); opacity: 0.6; }
.toast-info .toast-progress-bar { background: var(--info); opacity: 0.55; }

.toast-list:hover .toast-progress-bar {
    animation-play-state: paused;
}

@keyframes toast-life {
    from { transform: scaleX(1); }
    to { transform: scaleX(0); }
}

/* 队列积压徽标：MAX_VISIBLE 之外的等待消息数，让首屏 burst 的"后续还有"可预期 */
.toast-queue-hint {
    pointer-events: none;
    padding: 6px 20px 8px;
    text-align: center;
    font-size: 12px;
    letter-spacing: 0.04em;
    color: rgba(255, 255, 255, 0.45);
    font-family: 'Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', sans-serif;
    border-top: 1px dashed rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.03);
}

/* =========================================
   Vue Transition Group Classes
========================================= */

/* Default Enter/Leave Baseline */
.toast-enter-active,
.toast-leave-active {
    transition:
        transform 0.5s var(--island-spring-bouncy),
        opacity 0.4s ease-out,
        max-height 0.5s var(--island-spring-bouncy),
        padding 0.5s var(--island-spring-bouncy),
        filter 0.4s ease-out;
}

/* 进场级联：同帧 burst 多条时按列表序错峰 45ms，避免齐刷刷弹出（leave/move 不延迟） */
.toast-enter-active {
    transition-delay: calc(var(--i, 0) * 45ms);
}

@media (prefers-reduced-motion: reduce) {
    .toast-enter-active {
        transition-delay: 0ms;
    }

    .toast-progress {
        display: none;
    }
}

/* Success Priority: Fast, Bouncy, Playful */
.toast-success.toast-enter-active,
.toast-success.toast-leave-active {
    transition:
        transform 0.4s var(--island-spring-bouncy),
        opacity 0.3s ease-out,
        max-height 0.4s var(--island-spring-bouncy),
        padding 0.4s var(--island-spring-bouncy);
}

/* Error/Warning Priority: Slower, Steadier, Serious */
.toast-error.toast-enter-active,
.toast-error.toast-leave-active,
.toast-warning.toast-enter-active,
.toast-warning.toast-leave-active {
    transition:
        transform 0.6s var(--island-spring-stable),
        opacity 0.5s ease-out,
        max-height 0.6s var(--island-spring-stable),
        padding 0.6s var(--island-spring-stable);
}

/* Start State（blur 8→4px：首屏多条同时 enter 时模糊过渡叠加是掉帧大户） */
.toast-enter-from {
    opacity: 0;
    transform: translateY(-8px) scale(0.95);
    max-height: 0;
    padding-top: 0;
    padding-bottom: 0;
    filter: blur(4px);
}

/* End State（blur 10→6px，理由同上） */
.toast-leave-to {
    opacity: 0;
    transform: scale(0.9) translateY(-10px);
    max-height: 0;
    padding-top: 0;
    padding-bottom: 0;
    filter: blur(6px);
}

/* Morphing Container Layout Triggers */
.toast-leave-active {
    position: absolute;
    width: 100%;
}

.toast-move {
    transition: transform 0.5s var(--island-spring-bouncy);
}
</style>
