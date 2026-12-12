<template>
    <div v-show="pending || notice" class="turnstile-widget" :aria-busy="pending">
        <p role="status" aria-live="polite">{{ t(notice || 'auth.turnstileChecking') }}</p>
        <div ref="host" class="turnstile-host"></div>
    </div>
</template>
<script lang="ts" src="./TurnstileWidget.ts"></script>
<style scoped>
.turnstile-widget { width: 100%; min-width: 0; margin-top: 12px; text-align: center; color: var(--text-secondary); font-size: var(--fs-sm); }
.turnstile-widget p { margin: 6px 0; }
.turnstile-host { width: 100%; min-width: 0; overflow: hidden; }
@media (pointer: coarse) { .turnstile-host { min-height: 40px; } }
</style>
