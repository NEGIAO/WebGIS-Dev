<template><div ref="root" class="ui-tabs" role="tablist" :aria-label="ariaLabel" @keydown="onKeydown"><button v-for="(option, index) in options" :key="option.value" type="button" role="tab" :aria-selected="option.value === modelValue" :tabindex="option.value === modelValue ? 0 : -1" :disabled="option.disabled" @click="select(index)">{{ option.label }}</button></div></template>
<script lang="ts" src="./UiTabs.ts"></script>
<style scoped>
.ui-tabs { display: flex; gap: 4px; padding: 3px; background: var(--bg-secondary); border-radius: var(--radius-md); }
.ui-tabs button { flex: 1; border: 0; padding: 6px 10px; border-radius: var(--radius-sm); font-size: 12px; font-weight: 600; color: var(--text-secondary); background: transparent; cursor: pointer; transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease; }
.ui-tabs button[aria-selected="true"] { color: var(--brand-primary); background: var(--bg-primary); box-shadow: var(--shadow-sm); }
.ui-tabs button:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 2px; }
.ui-tabs button:disabled { opacity: .5; cursor: not-allowed; }
@media (pointer: coarse) { .ui-tabs button { min-height: 40px; } }
</style>
