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
                    <!-- 头部：与项目对话框统一 140° 渐变 + 经纬网格基因 + 可选图标徽章；传 #header 时整体接管 -->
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
   视觉基因：统一 140° 品牌/语义渐变头栏 + 静态经纬网格纹理 + 去描边四层投影 + 全令牌配色。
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

/* ===== 头部：与 LayerPropertiesDialog / ui-panel-theme 同源 140° 渐变 + 静态经纬网格（iOS Safari 安全） ===== */
.ui-dialog__head {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    flex-shrink: 0;
    padding: 15px 16px;
    overflow: hidden;
    background: linear-gradient(140deg, var(--brand-accent-muted) 0%, var(--brand-primary-dark) 100%);
    color: var(--text-on-brand);
}

.ui-dialog__head::after {
    content: '';
    position: absolute;
    inset: 0;
    background-image:
        linear-gradient(rgba(255, 255, 255, 0.07) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.07) 1px, transparent 1px);
    background-size: 24px 24px;
    -webkit-mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, #000 30%, transparent 100%);
    mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, #000 30%, transparent 100%);
    pointer-events: none;
}

.ui-dialog__head > * {
    position: relative;
    z-index: var(--z-local-content);
}

/* 语气变体：danger 为深红渐变（微暗遮罩确保左上角白字 ≥4.5:1）；
   warning 令牌为亮黄 #f8b600（配白字不可读），改用暖琥珀浅底 + 深琥珀字 */
.ui-dialog.is-tone-danger .ui-dialog__head {
    background:
        linear-gradient(140deg, rgba(0, 0, 0, 0.14) 0%, rgba(0, 0, 0, 0.04) 100%),
        linear-gradient(140deg, var(--danger) 0%, var(--danger-dark) 100%);
}

.ui-dialog.is-tone-warning .ui-dialog__head {
    background: linear-gradient(140deg, rgba(var(--warning-rgb), 0.16) 0%, var(--warning-bg) 100%);
    color: var(--warning-dark);
    box-shadow: inset 0 -1px 0 var(--warning-border);
}

.ui-dialog.is-tone-warning .ui-dialog__head::after {
    background-image:
        linear-gradient(rgba(var(--warning-rgb), 0.11) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--warning-rgb), 0.11) 1px, transparent 1px);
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
    background: rgba(255, 255, 255, 0.16);
    color: var(--text-on-brand);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.24);
}

.ui-dialog.is-tone-warning .ui-dialog__icon {
    background: rgba(var(--warning-rgb), 0.2);
    color: var(--warning-dark);
    box-shadow: inset 0 0 0 1px rgba(var(--warning-rgb), 0.34);
}

.ui-dialog__heading {
    flex: 1;
    min-width: 0;
}

.ui-dialog__title {
    margin: 0;
    font-size: 15.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
    line-height: 1.35;
    color: var(--text-on-brand);
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ui-dialog.is-tone-warning .ui-dialog__title {
    color: var(--warning-dark);
    text-shadow: none;
}

.ui-dialog__subtitle {
    margin: 2px 0 0;
    font-size: 11.5px;
    line-height: 1.35;
    color: rgba(255, 255, 255, 0.84);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ui-dialog.is-tone-warning .ui-dialog__subtitle {
    color: var(--text-secondary);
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
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.14);
    color: var(--text-on-brand);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, transform 0.15s ease;
}

.ui-dialog__close:hover {
    background: rgba(255, 255, 255, 0.28);
}

.ui-dialog.is-tone-warning .ui-dialog__close {
    background: rgba(var(--warning-rgb), 0.16);
    color: var(--warning-dark);
}

.ui-dialog.is-tone-warning .ui-dialog__close:hover {
    background: rgba(var(--warning-rgb), 0.28);
}

.ui-dialog__close:active {
    transform: scale(0.95);
}

.ui-dialog__close:focus-visible {
    outline: 2px solid rgba(255, 255, 255, 0.88);
    outline-offset: 2px;
}

.ui-dialog.is-tone-warning .ui-dialog__close:focus-visible {
    outline-color: var(--warning-dark);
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
        padding: 14px 16px;
    }

    .ui-dialog__body.is-padded {
        padding: 16px;
    }

    .ui-dialog__foot {
        padding: 12px 16px 14px;
    }
}
</style>
