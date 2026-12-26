# AI 影像地理重建导出 z19 级前期拦截与引导优化

- **日期**：2026-12-26
- **状态**：已完成

## 验证结果

### Automated Verified
- `cd frontend && npm run typecheck`：通过（0 errors）
- `npx eslint ... --max-warnings=0`（本次修改全部 6 个前端文件与测试）：通过（0 warnings, 0 errors）
- `npx vitest run tests/georef/georefStudioPanel.test.ts`：6/6 passed（新增 z19+ 拦截与切换 Google 影像恢复用例）
- `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL: 0
- `python Scripts/CheckVueParadigm.py frontend/src`：90/90 全部通过
- `python Scripts/CheckUiConventions.py`：通过
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0, BE SCC=0, barrels=7/7, inlineVue>150=0）

### Needs Real-Device / Manual Verification
- 浏览器中在「AI 影像地理重建 → 1 导出」选择 `天地图影像` 并框选小范围（触发 `z19` 预估），确认 `z19` 徽章高亮、警告卡片展示、导出按钮禁用，点击「切换为 Google 影像」后自动切换并解除拦截。

## 背景与根因

用户在「AI 影像地理重建 → 1 导出」中选择 `天地图影像`（`imagery_tianditu_preset`），框选约 `0.53 km × 0.53 km` 范围（默认 1024px 档）时：

1. `category-imagery.ts` 中 `imagery_tianditu` 未显式声明 `maxZoom`，`resolvePresetSourceInfo` 回退读取 OpenLayers 默认 `TileGrid.getMaxZoom()`（42 > 22），最终传给后端的 `max_zoom` 为 `undefined`。
2. 后端 `plan_export()` 根据目标分辨率（`~0.52 m/px`）向上取整计算出 `z19`（81 瓦片），但大多数影像底图（含天地图、高德、ESRI 等）仅稳定支持至 `z18`。
3. 前端未在预估阶段拦截，用户点击导出后后端探测/请求失败才报 `502, 当前范围在可用缩放层级内均无有效影像`。

## 设计方案

1. **在 `useGeorefExport.ts` 增加底图最大有效层级判定与前期拦截**（不修改全局地图 `maxZoom`，避免影响常规浏览）：
   - 常量 `GEOREF_DEFAULT_IMAGERY_MAX_ZOOM = 18`。
   - 辅助函数 `getGeorefPresetSupportedZoom(preset)`：
     - 自定义 URL / 无预设 → 返回 `18`；
     - 预设显式声明了 `maxZoom` → 返回 `Math.floor(preset.maxZoom)`（如 `imagery_google` / `imagery_gac` 为 `20`，`imagery_bing_aerial` 为 `19`）；
     - `id` / `label` 匹配 Google / 谷歌 → 返回 `20`（兼容 `google_Backend_Proxy_preset` 等未显式声明 `maxZoom` 的 Google 源）；
     - 其余影像底图默认返回 `18`。
   - 派生状态：`supportedMaxZoom`、`isZoomUnsupported`（`estimate.zoom > supportedMaxZoom`）、`zoomUnsupportedMessage`。
   - 拦截导出：`canExport` 在 `isZoomUnsupported` 为 `true` 时为 `false`；`exportPng()` 入口同步早退并弹出 warning 提示，不发起 `/api/georef/export` 请求。
2. **在 `GeorefStudio.ts` 增加推荐 Google 影像快速切换**：
   - 新增 `recommendedGooglePreset` 计算属性（优先 `imagery_gac_preset` → `imagery_google_preset` → `google_Backend_Proxy_preset` → 任意匹配 Google/谷歌 的预设）。
   - 新增 `switchToGoogleBasemap` 方法，调用 `basemapSync.onPresetChange(id)` 一键切换并同步主地图。
3. **在 `GeorefStudio.vue` 增强预估区视觉提示**：
   - 当 `isZoomUnsupported` 为 `true` 时，`z{z}` 徽章附加 `is-warn` 高亮样式。
   - 在指标条下方展示拦截提示卡片（`.gs-zoom-guard`），含警告文案与「切换为 Google 影像」快捷按钮（触屏 `@media (pointer: coarse)` 保证 ≥ 40px 高度）。
4. **补充中英文 i18n 文案**（`frontend/src/locales/zh-CN/misc.ts`、`en-US/misc.ts`）：
   - `georef.zoomUnsupportedWarn`
   - `georef.switchToGoogleImagery`

## 验收标准

- 选中 `天地图影像` 等默认 ≤ z18 的底图且预估层级为 `z19` 时：
  - `z19` 徽章高亮告警；
  - 展示前期拦截提示，明确建议切换 Google 影像或放大范围 / 降低画质档位；
  - 若当前列表存在 Google 影像预设，展示一键切换按钮；
  - 主导出按钮禁用，直接调用 `exportPng()` 也不会请求后端 `/api/georef/export`。
- 切换为 Google 影像（`maxZoom >= 19` 或匹配 Google）后，拦截自动解除并恢复可导出状态。
- 调整范围或分辨率使 `estimate.zoom <= 18` 后，拦截自动解除。
- 相关单元测试、TypeScript 类型检查、ESLint 及仓库一致性检查通过。

## 涉及文件

- `frontend/src/domains/common/data-import/composables/useGeorefExport.ts`
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`
- `frontend/src/domains/common/data-import/components/GeorefStudio.vue`
- `frontend/src/locales/zh-CN/misc.ts`
- `frontend/src/locales/en-US/misc.ts`
- `frontend/tests/georef/georefStudioPanel.test.ts`
