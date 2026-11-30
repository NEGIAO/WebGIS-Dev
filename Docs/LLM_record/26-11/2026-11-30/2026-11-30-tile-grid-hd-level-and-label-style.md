# 2026-11-30 瓦片网格：对齐高清渲染实际请求层级 + 标签样式调整

- **日期与时间**：2026-11-30 16:03
- **任务等级**：L2（修正既有 L2 功能的口径与样式，追加独立版本）

## 问题分析

**核心症状**：V3.7.20 的瓦片网格按视图显示层级 z 划分；但项目默认开启高清渲染（`tileHDRendering = true`），非整数 zoom 时 `alwaysPickFinerZoom` 会让底图请求 `z+1` 瓦片并缩小渲染。网格显示的编号/分割与实际请求瓦片不一致。同时左上角 HUD 文字干扰画面，瓦片标签位于瓦片中心且样式粗糙。

**根本原因**：
1. 网格层级取自 `view.getZoom()` 的整数部分，未读取 `tileHDRendering` 开关与 source 的 `skipHighResTile` 标志；
2. 像元宽度判定虽已读真实瓦片，但分辨率分母中的层级仍用显示 z，导致 HD 模式下 m/px 偏大 2 倍；
3. HUD 是上一版为解释 P 值加的辅助信息，用户明确不需要；标签中心锚点在密集瓦片时不易读。

**受影响模块**：`useMapTileGridOverlay.ts`（层级口径、标签锚点、样式）、`tileGridMath.ts`（无需改动，按传入 z 计算）、版本记录。

## 修改内容

1. 新增 `resolveRequestZoom`：整数 zoom → 显示层级 z；非整数 zoom 且 `tileHDRendering.value === true` 且主瓦片源未标记 `skipHighResTile` → `z+1`（钳制到 22）。网格边界、`z/x/y` 编号、`m/px` 全按该实际请求层级计算。
2. 主瓦片源选取：优先取最上层未标记 `skipHighResTile` 的可见栅格瓦片源；像元宽度优先取该源实测值，其余源作为回退。
3. 监听 `tileHDRendering` 变化，开关翻转时立即重算（关闭时停止 watch）。
4. 删除左上角 HUD DOM 及其创建/清理逻辑。
5. 标签锚点改为瓦片西北角，使用 OL `Text` 的 `offsetX/offsetY` 内缩 8px、`textAlign:'left'`、`textBaseline:'top'`。
6. 样式重做：网格线改淡青 1px 半透明；标签改小字号半透明深色底、浅色字、细描边、紧凑内距。

## 修改原因

- 用户明确要求网格必须反映实际请求瓦片，而非显示层级；默认高清渲染使两者常不一致。
- 左上角文字遮挡画面；瓦片中心标签不符合读图习惯。

## 影响范围

仅 OL 瓦片网格调试覆盖层；底图请求逻辑、高清渲染策略本身、TOC 与后端零改动。

## 解决方案

**层级判定依据**：与 `basemapLayerFactory.alwaysPickFinerZoom` 同源——整数 zoom 命中本层；非整数 zoom 且 HD 开启（非注记层）取更细一级。用 `Math.abs(zoom - Math.round(zoom)) < 1e-6` 判定整数，规避浮点误差。

**分辨率口径**：`r = 2πR / (P × 2^requestZ)`，地面值再乘 `cos(瓦片中心纬度)`；P 仍优先取 `tileloadend` 实测图像宽度。

## 性能指标

未实测。HD 模式下瓦片数为显示层级的约 4 倍，`maxTiles=2500` 上限保留，标签在瓦片屏幕宽度 <80px 时省略。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 0 错误；改动文件 ESLint 通过；`CheckStructureTree.py` 774/774 一致、`CheckConfigRegistry.py` 7 项全绿、`CheckVueParadigm.py` 73 个组件全通过；`npm run build` 成功（18.01s，仅有既存动态导入与 chunk 体积告警）。本轮未新增文件，结构树无需变更。

**待用户实机验证**：
1. 默认开启高清渲染时，放大到非整数 zoom：网格编号应为 `z+1`，且比上一版更密；m/px 约为上一版的一半。
2. 关闭高清渲染按钮：网格层级回到显示 z，编号与分割同步变化。
3. 每个瓦片文字位于左上角内侧、背景不遮挡影像主体；无左上角 HUD。
4. 触屏档按钮与工具行布局保持正常。

## 变更文件清单

- `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`：实际请求层级判定、HD 开关监听、删除 HUD、标签锚点与样式
- `README.md` / `Docs/Guide/CHANGELOG.md`：版本与变更摘要
- 本日志：新增

## 遗留与风险

- 多底图同时可见且各源 tilePixelRatio 不同时，以最上层非注记源为准；混合场景的 HUD 说明已删除，用户需自行确认当前主源。
- 仍未实机浏览器验证，不声称视觉通过。
