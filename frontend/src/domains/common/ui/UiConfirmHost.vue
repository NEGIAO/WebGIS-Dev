<template>
    <!-- 确认框宿主：全局只挂一次（App.vue），状态由 ui/confirm.ts 的单例驱动 -->
    <UiDialog
        :open="state.open"
        size="sm"
        layer="modal-high"
        :tone="dialogTone"
        :title="titleText"
        :show-close="true"
        :padded="true"
        @close="onDialogClose"
    >
        <template #icon>
            <AlertTriangle
                v-if="state.danger"
                :size="18"
                :stroke-width="2.1"
            />
            <CircleHelp
                v-else
                :size="18"
                :stroke-width="2.1"
            />
        </template>

        <p class="ui-confirm__message">{{ state.message }}</p>

        <template #footer>
            <button
                class="ui-confirm__btn is-cancel"
                type="button"
                data-autofocus
                @click="cancel"
            >
                {{ cancelText }}
            </button>
            <button
                class="ui-confirm__btn"
                :class="state.danger ? 'is-danger' : 'is-primary'"
                type="button"
                @click="accept"
            >
                {{ confirmText }}
            </button>
        </template>
    </UiDialog>
</template>

<script lang="ts" src="./UiConfirmHost.ts"></script>

<style scoped>
.ui-confirm__message {
    margin: 0;
    font-size: 14px;
    line-height: 1.68;
    color: var(--text-primary);
    word-break: break-word;
}

.ui-confirm__btn {
    min-width: 78px;
    height: 36px;
    padding: 0 16px;
    border: 0;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
    transition:
        background-color 0.16s ease,
        box-shadow 0.16s ease,
        color 0.16s ease,
        transform 0.14s ease;
}

.ui-confirm__btn.is-cancel:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

.ui-confirm__btn:active {
    transform: scale(0.97);
}

.ui-confirm__btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.ui-confirm__btn.is-primary {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    box-shadow: 0 3px 10px -2px rgba(var(--brand-primary-rgb), 0.42);
}

.ui-confirm__btn.is-primary:hover {
    transform: translateY(-1px);
    box-shadow: 0 6px 16px -3px rgba(var(--brand-primary-rgb), 0.5);
}

.ui-confirm__btn.is-primary:active {
    transform: translateY(0) scale(0.97);
}

.ui-confirm__btn.is-danger {
    background: linear-gradient(135deg, var(--danger), var(--danger-dark));
    color: var(--text-on-brand);
    box-shadow: 0 3px 10px -2px rgba(var(--danger-rgb), 0.42);
}

.ui-confirm__btn.is-danger:hover {
    transform: translateY(-1px);
    box-shadow: 0 6px 16px -3px rgba(var(--danger-rgb), 0.5);
}

.ui-confirm__btn.is-danger:active {
    transform: translateY(0) scale(0.97);
}

.ui-confirm__btn.is-danger:focus-visible {
    outline-color: var(--danger);
}

/* 触屏：确认/取消是高频点击目标，放宽到 40px */
@media (pointer: coarse) {
    .ui-confirm__btn {
        min-width: 92px;
        height: 40px;
        font-size: 14px;
    }
}
</style>
