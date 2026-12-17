<template>
    <div
        v-show="visible"
        class="turnstile-widget"
        :aria-busy="busy"
        :data-mode="isAuto ? 'gate' : 'lazy'"
    >
        <p
            v-if="statusText"
            :role="statusRole"
            aria-live="polite"
        >
            {{ t(statusText) }}
        </p>
        <div
            ref="host"
            class="turnstile-host"
        ></div>
        <button
            v-if="showRetry"
            type="button"
            class="turnstile-retry"
            @click="retryGate"
        >
            {{ t('auth.turnstileRetry') }}
        </button>
    </div>
</template>
<script lang="ts" src="./TurnstileWidget.ts"></script>
<style scoped>
.turnstile-widget {
    width: 100%;
    min-width: 0;
    margin: 4px 0 12px;
    text-align: center;
    color: var(--text-secondary);
    font-size: var(--fs-sm);
}

.turnstile-widget p {
    margin: 6px 0;
    line-height: 1.5;
}

.turnstile-host {
    width: 100%;
    min-width: 0;
    overflow: hidden;
}

.turnstile-retry {
    min-height: 36px;
    margin-top: 2px;
    padding: 6px 14px;
    border: 0;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.2s ease;
}

.turnstile-retry:hover {
    background: rgba(var(--brand-primary-rgb), 0.15);
}

@media (pointer: coarse) {
    .turnstile-host {
        min-height: 40px;
    }

    .turnstile-retry {
        min-height: 40px;
        padding: 10px 16px;
    }
}
</style>
