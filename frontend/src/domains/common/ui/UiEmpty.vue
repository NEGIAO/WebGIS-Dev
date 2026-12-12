<template><div class="ui-empty" :class="{ compact }" role="status"><p>{{ label }}</p><slot /></div></template>
<script lang="ts" src="./UiEmpty.ts"></script>
<style scoped>
.ui-empty { padding: 28px 16px; color: var(--text-secondary); text-align: center; font-size: 13px; }
.ui-empty.compact { padding: 10px; }
.ui-empty p { margin: 0; }
</style>
