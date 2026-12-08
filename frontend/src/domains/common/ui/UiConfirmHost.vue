<template>
    <!-- 确认框宿主：全局只挂一次（App.vue），状态由 ui/confirm.ts 的单例驱动 -->
    <UiDialog
        :open="state.open"
        size="sm"
        :title="titleText"
        :show-close="false"
        :padded="true"
        @close="onDialogClose"
    >
        <p class="ui-confirm__message">{{ state.message }}</p>

        <template #footer>
            <button
                class="ui-confirm__btn"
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
    font-size: 13px;
    line-height: 1.65;
    color: var(--text-secondary, #666);
    word-break: break-word;
}

.ui-confirm__btn {
    min-width: 72px;
    height: 32px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--radius-md, 6px);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-primary, #333);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.ui-confirm__btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
}

.ui-confirm__btn:focus-visible {
    outline: 2px solid var(--brand-primary, #4caf50);
    outline-offset: 1px;
}

.ui-confirm__btn.is-primary {
    background: var(--brand-primary, #4caf50);
    color: var(--text-on-brand, #fff);
}

.ui-confirm__btn.is-primary:hover {
    background: var(--brand-primary-dark, #2e7d32);
}

.ui-confirm__btn.is-danger {
    background: var(--danger, #ef4444);
    color: #fff;
}

.ui-confirm__btn.is-danger:hover {
    background: var(--danger-dark, #b91c1c);
}

/* 触屏：确认/取消是高频点击目标，放宽到 40px */
@media (pointer: coarse) {
    .ui-confirm__btn {
        min-width: 88px;
        height: 40px;
        font-size: 14px;
    }
}
</style>
