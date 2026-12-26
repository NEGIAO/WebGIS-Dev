# 范围框选视觉样式升级（2D/3D 高对比测绘取景框）

> **日期与时间**：2026-12-26（21:12+08:00）
> **状态**：已完成（8/8 仓库一致性门禁 PASS + 前端 typecheck / eslint / build / 定向单测全绿；`CheckBundleBudget.py` 增量已如实记录，未修改基线）
> **关联范围**：
> - `frontend/src/domains/common/data-import/utils/extentFrameStyle.ts`（新增纯函数样式与几何模块）
> - `frontend/src/domains/common/components/ExtentPicker.ts` / `ExtentPicker.vue`
> - `frontend/src/domains/common/components/CesiumExtentPicker.ts` / `CesiumExtentPicker.vue`
> - `Docs/Guide/frontend-structure.md`（同步登记 `extentFrameStyle.ts`）
> - `frontend/tests/ui/extentFrameStyle.test.ts`（新增样式/几何单测）

---

## 1. 现状问题分析

1. **单色细虚线无光晕衬底，多底图对比度差**：
   - 旧版 2D/3D 统一采用 `hydro_blue` 单层蓝色虚线（无白色外衬/casing），在海洋、河流、深色影像或蓝主题底图上极易「融进背景」；
   - 预览态仅用单层红色虚线，缺乏边界分离度。
2. **填色过浊，遮挡选区内地物细节**：
   - 旧版填充透明度为 `0.16`（预览 `0.12`），在卫星影像、高密度街景与地形上明显偏雾偏蓝。
3. **Cesium `rectangle.outline` 受 WebGL 1px 限制**：
   - `CesiumExtentPicker.ts` 依赖 `rectangle.outline = true`，在 Windows / ANGLE WebGL 驱动上无论设置多大 `outlineWidth` 实际均只渲染 1px 细线，视觉存在感弱。
4. **缺少测绘取景特征与现场尺寸感知**：
   - 缺少 L 型角标、中心微十字准星与框体尺寸标牌，用户必须反复回看侧栏才能判断范围大概有多大。
5. **未跟随全局主题色切换**：
   - 硬编码水系蓝与红色，绿色主题/蓝色主题下缺少品牌视觉一致性。

---

## 2. 选定方案：高对比测绘取景框（2D/3D 统一视觉语言）

### 共享纯函数层 `extentFrameStyle.ts`（零引擎依赖、零 6 位硬编码 hex）
- **动态主题色板 `resolveExtentFramePalette()`**：
  - 经 `readThemeToken` 读取 `--brand-primary-rgb` / `--brand-primary-dark-rgb` / `--brand-gold-rgb`（自动适配绿/蓝主题；Node/SSR 回退非 hex 的 `rgb/rgba` 默认值）。
  - **已确认态（committed）**：极低遮罩填充（`0.065`）、亮白外光晕（`rgba(255, 255, 255, 0.92)`）、主题深色主框（`0.95`）、主题色加粗四角 L 角标、半透明白底尺寸标牌与细主题描边。
  - **拖拽预览态（preview）**：极轻珊瑚红填充（`0.065`）、亮白外衬（`0.88`）、暖红虚线主框（`rgba(220, 38, 38, 0.95)`）。
- **尺寸标牌格式化 `formatExtentFrameLabel(bbox)`**：复用 `computeExtentMetrics` 与 `formatExtentKm`，输出如 `1.49 × 0.93 km`（若任一侧 `< 0.1 km` 可保持小数或 `m` 级显示，简洁清晰）。
- **四角 L 型角标几何生成器 `buildCornerBracketCoords(minX, minY, maxX, maxY, lenX, lenY)`**：返回 4 组 3 点折线，OL（EPSG:3857）与 Cesium（EPSG:4326）直接复用。

### 2D（`ExtentPicker.ts` / `ExtentPicker.vue`）
- 升级为 **OL 动态分辨率 `Style[]` 函数**（按 `themeKey` 缓存静态笔刷，避免高频重绘产生 GC 压力）：
  1. 通透填充 + 亮白外光晕矩形框（`width: 4.5`）
  2. 主题深色主框（`width: 1.8`，精炼虚线 `[8, 5]`）
  3. 屏幕像素自适应 **四角加粗 L 型角标**（白光晕 `5.8px` + 主题深色 `3.2px`，矩形小时等比收敛不重叠）
  4. **中心微十字准星**（仅当屏幕宽高 ≥ `64px` 时渲染）
  5. **顶部居中胶囊尺寸标牌**（`1.49 × 0.93 km`，仅当屏幕宽 ≥ `96px` 时渲染，避免小框拥挤）
- 自由框选原生 `DragBox` 改用专属类名 `ol-dragbox extent-picker-dragbox`，同步升级为双层高对比取景框，不波及地图上其他 `DragBox`。
- 缩略框 `.extent-metrics-rect` 与整体取景框配色呼应（加细外衬与圆角）。

### 3D（`CesiumExtentPicker.ts`）
- `previewEntity` 保留为通透填充 `rectangle`（`outline: false`，保持与既有生命周期/测试断言完全兼容）。
- 新增 `frameEntities`（全部标记 `name: '__extent_picker_overlay__'` 与 `properties: { isSystemOverlay: true, nonInteractive: true }`，统一受 `syncOverlayVisibility`、`removePreviewEntity` 与 `selectedEntityChanged` 保护管控）：
  - **双层贴地边框 `polyline`**（`clampToGround: true`）：通过 `PolylineOutlineMaterialProperty` 实现 **主色内核 + 亮白外衬**（彻底突破 WebGL `rectangle.outline` 1px 限制；若测试 mock 无该类则安全降级纯色）。
  - **四角加粗贴地 L 型角标 `polyline`**（白外衬 + 主色内核，长度按范围跨度自适应收敛，提交态显示）。
  - **顶部居中胶囊尺寸标牌 `label`**（带半透明白底背景、主题深色字与 `disableDepthTestDistance: POSITIVE_INFINITY`，提交态显示）。
- 拖拽预览中高效更新填充矩形与边框 `polyline` 坐标（不频繁销毁重建角标），松开提交时绘制完整角标与尺寸标牌；**并确保 `CesiumExtentPicker.ts` 行数保持在 700 行架构门禁以内**。

### 验收标准
1. `extentFrameStyle.ts` 为纯 TS（零 `ol`/`cesium` 依赖、零 6 位硬编码 hex），被 `ExtentPicker.ts` 和 `CesiumExtentPicker.ts` 共同复用，且已在 `Docs/Guide/frontend-structure.md` 登记。
2. 2D `ExtentPicker` 输出双层光晕描边、四角 L 角标、可选中心准星与顶部尺寸标牌，兼容小框退避与绿/蓝主题切换。
3. 3D `CesiumExtentPicker` 用 `clampToGround` 双层边框 + 四角 L 角标 + 尺寸标牌替代原 1px `rectangle.outline`，所有辅助实体均为非交互系统叠加层并跟随 `hideOverlay` / `revealOverlay` / `active` / `clearExtent` 同步显隐与销毁。
4. 定向单测、前端 `typecheck` / `eslint` / `build` 与全部 8 项仓库一致性门禁（含 `CheckArchGuardrails.py` `TS>700=23/23`）全部通过。

---

## 3. 改动文件清单

- `frontend/src/domains/common/data-import/utils/extentFrameStyle.ts`：新增零引擎依赖、零硬编码 hex 的共享样式与几何模块（动态主题色板 `resolveExtentFramePalette`、尺寸标牌格式化 `formatExtentFrameLabel`、闭合框 `buildRectRingCoords`、自适应四角 L 角标 `buildCornerBracketCoords` / `computeAdaptiveCornerLength`、Cesium 非交互元数据 `buildNonInteractiveOverlayMeta`）。
- `frontend/src/domains/common/components/cesiumExtentFrame.ts`：新增 3D 取景框装饰实体管理（`clampToGround` 双层边框 `polyline` + 4 条四角加粗 L 型角标 + 顶部居中胶囊尺寸 `label`，全部统一标记 `__extent_picker_overlay__` 并受 `setVisible` / `clear` 同步管控）。
- `frontend/src/domains/common/components/ExtentPicker.ts` / `ExtentPicker.vue`：升级为动态分辨率 OL `Style[]` 函数（低遮罩 `0.065` 填充 + 亮白光晕外衬 + 主题深色主框 + 四角加粗 L 角标 + 中心微十字准星 + 顶部尺寸标牌，小框自动退避）；按主题 key 缓存样式以跟随绿/蓝主题切换；自由框选 `DragBox` 改用专属类名 `extent-picker-dragbox` 与缩略框 `.extent-metrics-rect` 同步升级。
- `frontend/src/domains/common/components/CesiumExtentPicker.ts` / `CesiumExtentPicker.vue`：`rectangle` 改为纯通透填充（`outline: false`），经 `cesiumExtentFrame.ts` 绘制高对比贴地双层框、角标与尺寸标牌；`selectedEntityChanged` 保护同步覆盖 `frame.contains(entity)`；缩略框 `.extent-metrics-rect` 同步升级；文件行数保持 681 行（≤ 700）。
- `Docs/Guide/frontend-structure.md`：登记新增的 `extentFrameStyle.ts` 与 `cesiumExtentFrame.ts`。
- `frontend/tests/ui/extentFrameStyle.test.ts`：新增 4 条样式/几何/2D/3D 单测。
- `frontend/tests/ui/extentPickerOverlayLifecycle.test.ts`：更新 Cesium 实体断言为 6 个非交互实体（1 填充矩形 + 1 双层边框 + 4 角标）且统一随 `active` / `hideOverlay` / `revealOverlay` 切换显隐。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/extentFrameStyle.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts` — **2 文件 / 9 用例通过（EXIT 0）**。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src/domains/common/data-import/utils/extentFrameStyle.ts src/domains/common/components/cesiumExtentFrame.ts src/domains/common/components/ExtentPicker.ts src/domains/common/components/ExtentPicker.vue src/domains/common/components/CesiumExtentPicker.ts src/domains/common/components/CesiumExtentPicker.vue tests/ui/extentFrameStyle.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts --max-warnings=0`：PASS（EXIT 0；首轮与修订后复跑均 EXIT 0）。
  - `npm run build`：PASS（11.84s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；`CesiumExtentPicker.ts` 实测 `681` 行）。
  - `CheckStructureTree.py --quiet`：PASS（1064/1064，唯一 1000）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
- **包体积门禁（未修改基线）**：
  - `CheckBundleBudget.py`：EXIT 1（`cesium_container_gzip_kb` `188.54 > 188.21`、`entry_closure_gzip_kb` `86.06 > 86.02`、`entry_js_gzip_kb` `23.88 > 23.87`、`home_view_gzip_kb` `208.70 > 208.61`、`landing_view_gzip_kb` `15.37 > 14.20`，叠加工作区既有未提交变更与本轮样式升级增量）。

### Needs Real-Device / Manual Verification

- 2D/3D 在**浅色街道、深色夜间、卫星影像、海洋/河流**四类底图下目视核对双层光晕描边、四角 L 角标、中心微十字准星与顶部尺寸标牌（`m` / `km`）的清晰度与通透感。
- 切换绿色 / 蓝色主题后重新渲染范围框，确认取景框与标牌色调自动跟随当前主题。
- 缩放至选区极小（屏幕宽 `< 96px` / `< 64px` / `< 14px`）时确认标牌、中心准星与角标按预期优雅退避不拥挤。
- Cesium 3D 下确认贴地边框无 1px 细线发虚问题，且地形起伏处贴合良好、拖拽时预览边框流畅。
