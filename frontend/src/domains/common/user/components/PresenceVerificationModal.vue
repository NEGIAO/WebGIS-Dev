<template>
    <UiDialog
        :open="open"
        size="sm"
        :title="t('auth.presenceVerifyTitle')"
        :show-close="true"
        :close-on-overlay="false"
        :close-on-esc="true"
        @close="handleDismiss"
    >
        <div class="pv-body">
            <p class="pv-desc">
                {{ t('auth.presenceVerifyDesc') }}
            </p>
            <p
                v-if="!expired"
                class="pv-countdown"
                role="timer"
            >
                {{ t('auth.presenceVerifyCountdown', { seconds: remainingSeconds }) }}
            </p>
            <p
                v-else
                class="pv-error"
                role="alert"
            >
                {{ t('auth.presenceVerifyExpired') }}
            </p>
            <TurnstileWidget ref="turnstileRef" />
            <p
                v-if="error"
                class="pv-error"
                role="alert"
            >
                {{ error }}
            </p>
            <p
                v-if="success"
                class="pv-success"
                role="status"
            >
                {{ t('auth.presenceVerifySuccess') }}
            </p>
            <div
                v-if="!expired && !success"
                class="pv-actions"
            >
                <button
                    type="button"
                    class="pv-button"
                    :disabled="submitting"
                    @click="handleVerify"
                >
                    {{ submitting ? t('auth.presenceVerifyChecking') : t('auth.presenceVerifyButton') }}
                </button>
                <button
                    type="button"
                    class="pv-secondary-button"
                    @click="handleDismiss"
                >
                    {{ t('auth.presenceVerifyDismiss') }}
                </button>
            </div>
        </div>
    </UiDialog>
</template>
<script lang="ts" src="./PresenceVerificationModal.ts"></script>
<style scoped>
.pv-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    text-align: center;
}

.pv-desc {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--fs-sm);
    line-height: 1.6;
}

.pv-countdown {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--fs-sm);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.pv-error {
    margin: 0;
    color: var(--danger-dark);
    font-size: var(--fs-sm);
    line-height: 1.5;
}

.pv-success {
    margin: 0;
    color: var(--success);
    font-size: var(--fs-sm);
    font-weight: 600;
}

.pv-actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.pv-button {
    width: 100%;
    min-height: 40px;
    padding: 9px 16px;
    border: 0;
    border-radius: 10px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    font-size: var(--fs-sm);
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s ease;
}

.pv-button:hover:not(:disabled) {
    opacity: 0.9;
}

.pv-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
}

.pv-secondary-button {
    width: 100%;
    min-height: 38px;
    padding: 8px 16px;
    border: 1px solid var(--border-light);
    border-radius: 10px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: var(--fs-sm);
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.pv-secondary-button:hover {
    background: var(--bg-hover);
}

@media (pointer: coarse) {
    .pv-button,
    .pv-secondary-button {
        min-height: 44px;
        font-size: var(--fs-md);
    }
}
</style>
