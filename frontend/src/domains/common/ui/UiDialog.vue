<template>
    <Teleport to="body">
        <Transition name="ui-dialog">
            <div
                v-if="open"
                class="ui-dialog-layer"
                :class="layerClass"
                role="presentation"
                @pointerdown.self="onOverlayPointerDown"
            >
                <div
                    ref="dialogRef"
                    class="ui-dialog"
                    :class="dialogClasses"
                    role="dialog"
                    aria-modal="true"
                    :aria-labelledby="labelledBy"
                    :aria-label="labelledBy ? undefined : ariaLabel"
                    tabindex="-1"
                >
                    <!-- 头部：默认制图纹理 + 语气色带 + 可选图标徽章；传 #header 时整体接管 -->
                    <slot name="header">
                        <header class="ui-dialog__head">
                            <div
                                v-if="$slots.icon"
                                class="ui-dialog__icon"
                            >
                                <slot name="icon" />
                            </div>
                            <div class="ui-dialog__heading">
                                <h2
                                    :id="titleId"
                                    class="ui-dialog__title"
                                >
                                    {{ title }}
                                </h2>
                                <p
                                    v-if="subtitle"
                                    class="ui-dialog__subtitle"
                                >
                                    {{ subtitle }}
                                </p>
                            </div>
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
   视觉基因：制图经纬网格微纹理头栏 + 顶部语气色带 + 去描边四层投影 + 全令牌配色。
   行为约定：焦点陷阱 / 滚动锁 / Esc / 外部点击 / 焦点归还，由 ui/composables 提供。
   ========================================================================== */

.ui-dialog-layer {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.48);
    backdrop-filter: blur(6px) saturate(1.15);
}

.ui-dialog-layer.is-high {
    z-index: var(--z-modal-high);
}

.ui-dialog {
    display: flex;
    flex-direction: column;
    width: min(440px, 100%);
    max-height: min(84vh, 760px);
    overflow: hidden;
    background: var(--bg-primary);
    color: var(--text-primary);
    border-radius: 16px;
    box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.7) inset,
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 4px 14px -2px rgba(var(--shadow-rgb, 20, 45, 25), 0.12),
        0 24px 48px -12px rgba(var(--shadow-rgb, 20, 45, 25), 0.28);
    outline: none;
}

.ui-dialog.is-md {
    width: min(560px, 100%);
}

.ui-dialog.is-lg {
    width: min(760px, 100%);
}

/* ===== 头部：顶部语气色带 + 柔和渐变底 + 静态经纬网格（iOS Safari 安全） ===== */
.ui-dialog__head {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    flex-shrink: 0;
    padding: 17px 18px 14px;
    overflow: hidden;
    background: linear-gradient(
        135deg,
        rgba(var(--brand-primary-rgb), 0.09) 0%,
        rgba(var(--brand-primary-rgb), 0.025) 60%,
        transparent 100%
    );
    box-shadow: inset 0 -1px 0 rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.ui-dialog__head::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 3px;
    background: linear-gradient(
        90deg,
        var(--brand-primary) 0%,
        var(--brand-accent-light) 55%,
        var(--brand-primary-dark) 100%
    );
    pointer-events: none;
}

.ui-dialog__head::after {
    content: '';
    position: absolute;
    inset: 0;
    background-image:
        linear-gradient(rgba(var(--shadow-rgb, 20, 45, 25), 0.04) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--shadow-rgb, 20, 45, 25), 0.04) 1px, transparent 1px);
    background-size: 20px 20px;
    -webkit-mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.85) 0%, transparent 100%);
    mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.85) 0%, transparent 100%);
    pointer-events: none;
}

.ui-dialog__head > * {
    position: relative;
    z-index: var(--z-local-content);
}

/* 语气变体 */
.ui-dialog.is-tone-danger .ui-dialog__head {
    background: linear-gradient(
        135deg,
        rgba(var(--danger-rgb), 0.1) 0%,
        rgba(var(--danger-rgb), 0.02) 62%,
        transparent 100%
    );
}

.ui-dialog.is-tone-danger .ui-dialog__head::before {
    background: linear-gradient(90deg, var(--danger) 0%, var(--danger-dark) 100%);
}

.ui-dialog.is-tone-warning .ui-dialog__head {
    background: linear-gradient(
        135deg,
        rgba(var(--warning-rgb), 0.13) 0%,
        rgba(var(--warning-rgb), 0.03) 62%,
        transparent 100%
    );
}

.ui-dialog.is-tone-warning .ui-dialog__head::before {
    background: linear-gradient(90deg, var(--warning) 0%, var(--warning-dark) 100%);
}

/* 语义图标方圆徽章 */
.ui-dialog__icon {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    box-shadow:
        inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.18),
        0 2px 6px -2px rgba(var(--brand-primary-rgb), 0.22);
}

.ui-dialog.is-tone-danger .ui-dialog__icon {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
    box-shadow:
        inset 0 0 0 1px rgba(var(--danger-rgb), 0.2),
        0 2px 6px -2px rgba(var(--danger-rgb), 0.24);
}

.ui-dialog.is-tone-warning .ui-dialog__icon {
    background: rgba(var(--warning-rgb), 0.16);
    color: var(--warning-dark);
    box-shadow:
        inset 0 0 0 1px rgba(var(--warning-rgb), 0.24),
        0 2px 6px -2px rgba(var(--warning-rgb), 0.22);
}

.ui-dialog__heading {
    flex: 1;
    min-width: 0;
}

.ui-dialog__title {
    margin: 0;
    font-size: 15.5px;
    font-weight: 700;
    letter-spacing: -0.01em;
    line-height: 1.35;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ui-dialog__subtitle {
    margin: 2px 0 0;
    font-size: 12px;
    line-height: 1.4;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ui-dialog__close {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, transform 0.15s ease;
}

.ui-dialog__close:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.ui-dialog.is-tone-danger .ui-dialog__close:hover {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
}

.ui-dialog.is-tone-warning .ui-dialog__close:hover {
    background: rgba(var(--warning-rgb), 0.18);
    color: var(--warning-dark);
}

.ui-dialog__close:active {
    transform: scale(0.95);
}

.ui-dialog__close:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

/* ===== 内容区 ===== */
.ui-dialog__body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
}

.ui-dialog__body.is-padded {
    padding: 18px 20px;
}

.ui-dialog__body::-webkit-scrollbar {
    width: 6px;
}

.ui-dialog__body::-webkit-scrollbar-track {
    background: transparent;
}

.ui-dialog__body::-webkit-scrollbar-thumb {
    background-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
    border-radius: 4px;
}

.ui-dialog__body::-webkit-scrollbar-thumb:hover {
    background-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.28);
}

/* ===== 页脚 ===== */
.ui-dialog__foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    flex-shrink: 0;
    padding: 12px 20px 16px;
    background: var(--bg-secondary);
    box-shadow: inset 0 1px 0 rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

/* ===== 入场/退场：弹性缓动，只动 opacity 与 transform ===== */
.ui-dialog-enter-active,
.ui-dialog-leave-active {
    transition: opacity 0.2s ease;
}

.ui-dialog-enter-active .ui-dialog,
.ui-dialog-leave-active .ui-dialog {
    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
}

.ui-dialog-enter-from,
.ui-dialog-leave-to {
    opacity: 0;
}

.ui-dialog-enter-from .ui-dialog,
.ui-dialog-leave-to .ui-dialog {
    transform: translateY(10px) scale(0.96);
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

/* 触屏：关闭按钮放宽到 40px 触控目标 */
@media (pointer: coarse) {
    .ui-dialog__close {
        width: 40px;
        height: 40px;
        margin: -5px -5px -5px 0;
    }
}

@media (max-width: 520px) {
    .ui-dialog-layer {
        padding: 12px;
    }

    .ui-dialog {
        max-height: min(88vh, 760px);
    }

    .ui-dialog__head {
        padding: 15px 16px 12px;
    }

    .ui-dialog__body.is-padded {
        padding: 16px;
    }

    .ui-dialog__foot {
        padding: 12px 16px 14px;
    }
}
</style>
