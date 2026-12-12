<template><component :is="as" ref="root" role="menu" :aria-label="ariaLabel || undefined" :style="style" @keydown="onKeydown"><slot /></component></template>
<script lang="ts" src="./UiMenu.ts"></script>
