<template>
    <div
        ref="containerRef"
        class="lil-gui-host"
    ></div>
</template>

<script lang="ts" src="./LilGuiControls.ts"></script>

<style scoped>
.lil-gui-host {
    min-width: 0;
}

.lil-gui-host :deep(.cesium-lil-gui) {
    width: 100% !important;
    overflow: hidden;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text-primary);
    --background-color: transparent;
    --title-background-color: rgba(var(--brand-primary-rgb), 0.1);
    --title-text-color: var(--text-primary);
    --text-color: var(--text-primary);
    --widget-color: rgba(0, 0, 0, 0.05);
    --hover-color: rgba(var(--brand-primary-rgb), 0.1);
    --focus-color: rgba(var(--brand-primary-rgb), 0.22);
    --number-color: var(--brand-accent-dark);
    --string-color: var(--brand-accent-dark);
    --font-size: 11px;
    --input-font-size: 11px;
    --widget-height: 24px;
    --title-height: 30px;
    --name-width: 46%;
    --slider-input-width: 31%;
    --color-input-width: 31%;
    --widget-border-radius: 6px;
}

.lil-gui-host :deep(.cesium-lil-gui > .lil-title) {
    /* 视觉隐藏 lil-gui 自带标题（避免与 module-head 重复），保留 DOM 以维持折叠逻辑 */
    height: 0;
    min-height: 0 !important;
    padding: 0 !important;
    margin: 0 !important;
    overflow: hidden;
    border: none !important;
    font-size: 0;
    line-height: 0;
}

.lil-gui-host :deep(.cesium-lil-gui .lil-gui > .lil-title) {
    width: 100%;
    min-height: 32px;
    height: 32px;
    margin: 6px 0 2px;
    padding: 0 10px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 650;
    line-height: 32px;
    text-align: left;
    box-shadow: none;
}

.lil-gui-host :deep(.cesium-lil-gui .lil-gui > .lil-title:focus-visible) {
    outline: 2px solid var(--brand-primary);
    outline-offset: -2px;
}

.lil-gui-host :deep(.cesium-lil-gui .lil-children) {
    padding: 6px;
}

.lil-gui-host :deep(.cesium-lil-gui .lil-controller) {
    min-height: 30px;
    border-radius: 7px;
}

.lil-gui-host :deep(.cesium-lil-gui .lil-name) {
    overflow: hidden;
    color: rgba(31, 41, 55, 0.85);
    font-weight: 700;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.lil-gui-host :deep(.cesium-lil-gui input),
.lil-gui-host :deep(.cesium-lil-gui select) {
    color: var(--brand-accent-dark);
}

/* 复选框、滑块与数值文本统一使用主题色（绿/蓝自动联动），替代 lil-gui 默认黑线 */
.lil-gui-host :deep(.cesium-lil-gui .lil-controller.lil-boolean input[type="checkbox"]) {
    border: 1px solid rgba(var(--brand-primary-rgb), 0.35);
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.lil-gui-host :deep(.cesium-lil-gui .lil-controller.lil-boolean input[type="checkbox"]:checked) {
    border-color: var(--brand-primary);
    background: var(--brand-primary);
    color: var(--text-on-brand);
}

.lil-gui-host :deep(.cesium-lil-gui .lil-controller.lil-number .lil-slider) {
    background: rgba(var(--brand-primary-rgb), 0.12);
    border-radius: var(--widget-border-radius);
}

.lil-gui-host :deep(.cesium-lil-gui .lil-controller.lil-number .lil-slider .lil-fill) {
    background: rgba(var(--brand-primary-rgb), 0.24);
    border-right: 2px solid var(--brand-primary);
}

.lil-gui-host :deep(.cesium-lil-gui .lil-controller.lil-number input[type="text"]) {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-accent-dark);
    font-weight: 600;
}

/* ===== 模块内嵌下拉 option 弹出层（lil-gui 动态注入的 .lil-selector） =====
   lil-gui select 框底为 --widget-color 半透明冰蓝、显示正常，但其展开的 <option>
   弹出层为浏览器原生白底，与继承的浅色字叠加成「白底白字」不可读；
   显式接管 option 配色 + color-scheme 暗色化弹层框架，与工具面板暗色观感对齐。
   :deep() 编译后 data-v 属性锚定在 .lil-gui-host 宿主上，对运行时注入 DOM 依然命中。 */
.lil-gui-host :deep(.cesium-lil-gui select) {
    color-scheme: light;
}

.lil-gui-host :deep(.cesium-lil-gui select option) {
    background: var(--bg-primary);
    color: var(--text-primary);
}

.lil-gui-host :deep(.cesium-lil-gui select option:hover) {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--text-primary);
}

.lil-gui-host :deep(.cesium-lil-gui select option:checked) {
    background: rgba(var(--brand-primary-rgb), 0.22);
    color: var(--brand-primary-dark);
}

.lil-gui-host :deep(.cesium-lil-gui .lil-controller.lil-disabled) {
    opacity: 0.46;
}
</style>
