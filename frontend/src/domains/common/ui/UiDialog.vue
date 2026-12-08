<template>
    <Teleport to="body">
        <Transition name="ui-dialog">
            <div
                v-if="open"
                class="ui-dialog-layer"
                role="presentation"
                @pointerdown.self="onOverlayPointerDown"
            >
                <div
                    ref="dialogRef"
                    class="ui-dialog"
                    :class="sizeClass"
                    role="dialog"
                    aria-modal="true"
                    :aria-labelledby="labelledBy"
                    :aria-label="labelledBy ? undefined : ariaLabel"
                    tabindex="-1"
                >
                    <!-- 头部：默认「标题 + 关闭」；调用方传 #header 时整体接管（如品牌渐变头） -->
                    <slot name="header">
                        <header class="ui-dialog__head">
                            <h2
                                :id="titleId"
                                class="ui-dialog__title"
                            >
                                {{ title }}
                            </h2>
                            <button
                                v-if="showClose"
                                class="ui-dialog__close"
                                type="button"
                                :aria-label="closeLabel"
                                :title="closeLabel"
                                @click="requestClose"
                            >
                                <X :size="16" />
                            </button>
                        </header>
                    </slot>

                    <div
                        class="ui-dialog__body"
                        :class="{ 'is-padded': padded }"
                    >
                        <slot />
                    </div>

                    <footer
                        v-if="$slots.footer"
                        class="ui-dialog__foot"
                    >
                        <slot name="footer" />
                    </footer>
                </div>
            </div>
        </Transition>
    </Teleport>
</template>

<script lang="ts" src="./UiDialog.ts"></script>

<style scoped>
/* ==========================================================================
   对话框原语（UiDialog）
   视觉约定：无描边（边界用环状阴影）、分层投影、单档圆角（--panel-radius）。
   行为约定：焦点陷阱 / 滚动锁 / Esc / 外部点击 / 焦点归还，全部由 ui/composables 提供。
   ========================================================================== */

.ui-dialog-layer {
    position: fixed;
    inset: 0;
    /* 层级走令牌：--z-modal(2000)，嵌套确认框由 --z-modal-high 覆盖 */
    z-index: var(--z-modal, 2000);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.42);
    backdrop-filter: blur(3px);
}

.ui-dialog {
    display: flex;
    flex-direction: column;
    width: min(440px, 100%);
    max-height: min(84vh, 760px);
    overflow: hidden;
    background: var(--bg-primary, #fff);
    color: var(--text-primary, #333);
    border-radius: var(--panel-radius, 12px);
    /* 去描边：1px 接触环 + 面板投影（复用既有令牌，不新增第四套） */
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        var(--panel-shadow, 0 8px 32px rgba(0, 0, 0, 0.15));
    outline: none;
}

.ui-dialog.is-md {
    width: min(560px, 100%);
}

.ui-dialog.is-lg {
    width: min(760px, 100%);
}

/* 头部：淡底区分层次，不用分隔线 */
.ui-dialog__head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
    padding: 14px 16px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.02);
}

.ui-dialog__title {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--text-primary, #333);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ui-dialog__close {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary, #666);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.ui-dialog__close:hover {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.1);
    color: var(--brand-primary-dark, #2e7d32);
}

.ui-dialog__close:focus-visible {
    outline: 2px solid var(--brand-primary, #4caf50);
    outline-offset: 1px;
}

/* 内容区：默认无内边距（自带 padding 的旧内容直接迁移），padded 时给 16px */
.ui-dialog__body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
}

.ui-dialog__body.is-padded {
    padding: 16px;
}

.ui-dialog__foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    flex-shrink: 0;
    padding: 12px 16px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.02);
}

/* ===== 入场/退场：只动 opacity 与 transform，不参与布局 ===== */
.ui-dialog-enter-active,
.ui-dialog-leave-active {
    transition: opacity 0.18s ease;
}

.ui-dialog-enter-active .ui-dialog,
.ui-dialog-leave-active .ui-dialog {
    transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.18s ease;
}

.ui-dialog-enter-from,
.ui-dialog-leave-to {
    opacity: 0;
}

.ui-dialog-enter-from .ui-dialog,
.ui-dialog-leave-to .ui-dialog {
    transform: translateY(10px) scale(0.98);
    opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
    .ui-dialog-enter-active,
    .ui-dialog-leave-active,
    .ui-dialog-enter-active .ui-dialog,
    .ui-dialog-leave-active .ui-dialog {
        transition: none;
    }

    .ui-dialog-enter-from .ui-dialog,
    .ui-dialog-leave-to .ui-dialog {
        transform: none;
    }
}

/* 触屏：关闭按钮放宽到 40px 触控目标（判据用 pointer，不用宽度断点） */
@media (pointer: coarse) {
    .ui-dialog__close {
        width: 40px;
        height: 40px;
        margin: -6px -6px -6px 0;
    }
}

@media (max-width: 520px) {
    .ui-dialog-layer {
        padding: 12px;
    }

    .ui-dialog {
        max-height: min(88vh, 760px);
    }
}
</style>
