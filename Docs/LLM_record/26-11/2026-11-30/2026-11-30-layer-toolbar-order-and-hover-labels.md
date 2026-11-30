# 2026-11-30 图层面板工具行顺序与悬停提示补全

- **日期与时间**：2026-11-30 16:22
- **任务等级**：L2（既有 UI 的布局与文案调整，追加独立版本）

## 问题分析

**核心症状**：用户截图显示工具行顺序为「底图标签 → HD → 底图选择器 → 图层排序 → 经纬线 → 瓦片网格 → 收起」，要求改为「HD → 图层排序 → 底图选择器 → 经纬线 → 瓦片网格」。此外只有经纬线与瓦片网格有悬停文字，其余图标按钮没有。

**根本原因**：
1. 桌面端 `.controls-row` 作为独立 flex 容器挂在 `.main-row` 末尾（`order:3`），内部三个按钮无法与前面的选择器交错排序；
2. V3.7.20 只给经纬线/瓦片网格加了 `has-hover-label` 与 `data-label`，其余图标按钮沿用原生 `title`，悬停样式不统一。

**受影响模块**：`LayerControlPanel.vue`（DOM class/data-label、CSS order 与 display）、版本记录。

## 修改内容

1. `.controls-row` 改为 `display: contents`（桌面与触屏一致），解除其独立 flex 容器身份，使内部按钮直接参与父级排版。
2. 为按钮补显式 `order`：HD=1、图层排序=2、底图选择器=3、经纬线=4、瓦片网格=5、重置链路=6、收起=7；「底图」文字标签保持默认 0。
3. 移除原 `.mobile-toolbar > .icon-toggle { order:1 }` 与 `.controls-row { order:3 }`，避免与新顺序冲突。
4. 为 HD、图层排序、重置链路、收起四个按钮补 `has-hover-label` 与 `data-label`（高清渲染 / 底图排序 / 重置链路 / 收起面板），统一悬停浮现样式；触屏档仍隐藏浮现文字。

## 修改原因

- 用户指定的操作优先级：先选渲染与排序，再选底图，最后是辅助网格；
- 所有图标按钮应有一致的悬停提示，避免用户需要依赖原生 title 或猜测图标含义。

## 影响范围

仅 OL 图层面板工具行 DOM 顺序与 CSS；交互逻辑、地图覆盖层、TOC 与后端零改动。

## 解决方案

**布局方案**：`display:contents` + `order`。桌面父级 `.main-row` 为横向 flex，所有控件交错排序；触屏父级 `.mobile-toolbar` 仍为 40px 高按钮行，底图选择器独占下一行，顺序由各自 order 保证。

**文案口径**：`data-label` 用短标签（不超过 5 字），原生 `title` 保留长说明，两者互补。

## 性能指标

不适用（纯 CSS/DOM 属性调整）。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 0 错误；改动文件 ESLint 通过；结构树 774/774、配置登记 7 项全绿、Vue 范式 73 个组件全通过；`npm run build` 成功（28.45s）。

**待用户实机验证**：
1. 桌面顺序：底图标签、HD、图层排序、底图选择器、经纬线、瓦片网格、收起；异常态重置按钮位于收起前。
2. 触屏档按钮行顺序一致，选择器仍在独立行，320px 下不溢出。
3. 六个图标按钮 hover 均出现文字，且文字不遮挡相邻按钮。

## 变更文件清单

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`：按钮 class/data-label、CSS order 与 display
- `README.md` / `Docs/Guide/CHANGELOG.md`：版本与摘要
- 本日志：新增

## 遗留与风险

- `display:contents` 在极老旧浏览器支持有限；项目目标为现代浏览器，未做降级；未实机验证，不声称视觉通过。
