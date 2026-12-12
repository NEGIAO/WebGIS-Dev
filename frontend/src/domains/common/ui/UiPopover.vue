<template><Teleport to="body"><div v-if="open" ref="panel" class="ui-popover" tabindex="-1" :style="style" :role="role" :aria-label="ariaLabel || undefined" v-bind="$attrs"><slot /></div></Teleport></template>
<script lang="ts" src="./UiPopover.ts"></script>
<style scoped>
.ui-popover { z-index: var(--z-modal-high); box-sizing: border-box; width: max-content; min-width: 0; overflow: auto; outline: none; scrollbar-width: thin; background: var(--panel-bg); color: var(--text-primary); border-radius: var(--panel-radius); box-shadow: var(--panel-shadow); }
@media (pointer: coarse) { .ui-popover { max-width: calc(100vw - 16px); } }
</style>
