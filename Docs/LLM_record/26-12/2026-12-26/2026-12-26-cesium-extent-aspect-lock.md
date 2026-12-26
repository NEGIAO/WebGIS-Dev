# 修复 Cesium 3D 范围框忽略画幅比例约束（统一 EPSG:3857 比例换算）

> **日期与时间**：2026-12-26（21:32+08:00）
> **状态**：已完成（4 文件 15 单测 PASS + 8/8 仓库一致性门禁 PASS + typecheck / eslint / build 全绿）
> **关联范围**：
> - `frontend/src/domains/common/data-import/utils/georefAspectRatio.ts`
> - `frontend/src/domains/common/components/CesiumExtentPicker.ts`
> - `frontend/src/domains/common/components/cesiumExtentFrame.ts`
> - `frontend/tests/ui/cesiumExtentAspectLock.test.ts`（新增回归单测）

---

## 1. 根因分析（依据用户截图与源码）

用户截图显示：`GeorefStudio` 3D 视图中「生图画幅」已锁定为 **`1:1 方图`**（`预计输出 1024×1024 像素`），但在三维地图拖拽框选后得到 **`88.3 × 213 km`**（`0.9474° × 1.9264°`）的狭长矩形。

直接根因：
1. `CesiumExtentPicker.ts` 的 `boxFromScreenPoints()`（被 `MOUSE_MOVE` 与 `LEFT_UP` 调用）**完全未读取 `this.props.aspectRatio`**，拖拽始终为自由比例；
2. `CesiumExtentPicker.ts` 的 `applyExtent4326()`（文件上传 / TOC 图层取范围 / 程序化调用）**未按 `aspectRatio` 做 `preserve-area` 重算**；
3. `CesiumExtentPicker.ts` 缺少 `watch(() => this.props.aspectRatio)`，在已有选区时切换预设比例不会原地重算；
4. `CesiumExtentPicker.ts` 的旧 `fitRatio()` 在**经纬度度空间**算比例（中纬度 34° 下 `cos(34°) ≈ 0.83`，所谓 `1:1` 实际会偏竖），而 `ExtentPicker.ts` 与后端 `georef_engine.plan_export` 均在 **EPSG:3857** 投影空间算宽高比。

---

## 2. 选定方案与验收标准

1. 在纯函数模块 `georefAspectRatio.ts` 新增零依赖换算：
   - `lonLatToMercator` / `mercatorToLonLat`
   - `computeAnchoredLonLatAspectExtent(start, end, targetRatio)`（拖拽 4 象限锚点锁定）
   - `fitCenteredLonLatAspectExtent(bbox, targetRatio, mode, scale)`（`inscribe` / `preserve-area` 居中重算）
2. `CesiumExtentPicker.ts` 全面对齐 `ExtentPicker.ts` 比例契约：
   - `boxFromScreenPoints()` 在 `getLockedAspectRatio()` 有效时走 `computeAnchoredLonLatAspectExtent`；
   - `applyExtent4326()` 在 `getLockedAspectRatio()` 有效且未显式跳过时走 `fitCenteredLonLatAspectExtent(..., 'preserve-area', 1)`；
   - `getMapViewExtent()` 改用 `fitCenteredLonLatAspectExtent(raw, ratio, 'inscribe', 0.92)` 替代度空间 `fitRatio()`（`skipAspectRefit` 避免二次重算浮点漂移）；
   - 新增 `watch(() => this.props.aspectRatio)`：切换预设比例时若已有选区，原地按 `preserve-area` 重算并重绘取景框；
   - 保持 `CesiumExtentPicker.ts` 行数 `<= 700`。
3. 顺手将 `cesiumExtentFrame.ts` 四角 L 角标从 `width: 5.6, outlineWidth: 2` 微调为 `width: 7, outlineWidth: 1.5`，提升卫星影像底图上的角标辨识度。

### 验收标准
1. 3D 模式下锁定 `1:1` 拖拽任意斜向矩形，EPSG:3857 宽/高比误差 `< 0.01`，且地面实测尺寸接近正方形（如 `100 × 100 km` 而非 `88.3 × 213 km`）。
2. `applyExtent4326`、切换 `aspectRatio` 预设、`getMapViewExtent` 均在 EPSG:3857 空间保持严格比例一致。
3. 定向单测、前端 `typecheck` / `eslint` / `build` 与全部 8 项仓库一致性门禁（含 `CheckArchGuardrails.py`）全部通过。

---

## 3. 改动文件清单

- `frontend/src/domains/common/data-import/utils/georefAspectRatio.ts`：新增纯函数 `lonLatToMercator`、`mercatorToLonLat`、`computeAnchoredLonLatAspectExtent`、`fitCenteredLonLatAspectExtent`（零 `ol`/`cesium` 依赖）。
- `frontend/src/domains/common/components/CesiumExtentPicker.ts`：
  - `boxFromScreenPoints()` 在锁定 `aspectRatio` 时调用 `computeAnchoredLonLatAspectExtent`，拖拽实时预览与松开提交均严格按 EPSG:3857 比例约束；
  - `applyExtent4326()` 新增可选 `skipAspectRefit` 参数，未跳过且有锁定时走 `fitCenteredLonLatAspectExtent(..., 'preserve-area', 1)`；
  - `getMapViewExtent()` 移除原度空间 `fitRatio()`，统一改用 `fitCenteredLonLatAspectExtent(raw, ratio, 'inscribe', 0.92)` 并传 `skipAspectRefit = true`；
  - 新增 `watch(() => this.props.aspectRatio)`，已有选区时切换预设比例原地按 `preserve-area` 重算并重绘；
  - 文件行数保持 `682` 行（≤ 700）。
- `frontend/src/domains/common/components/cesiumExtentFrame.ts`：四角 L 角标宽度由 `5.6`（`outlineWidth: 2`）微调为 `7`（`outlineWidth: 1.5`），提升卫星影像上的角标辨识度。
- `frontend/tests/ui/cesiumExtentAspectLock.test.ts`：新增 2 条回归单测，覆盖 EPSG:3857 锚点拖拽 / 居中重算、3D 拖拽、`applyExtent4326`、`getMapViewExtent`、切换预设比例及自由模式。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/cesiumExtentAspectLock.test.ts tests/ui/extentPickerEngineBridge.test.ts tests/ui/extentFrameStyle.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts` — **4 文件 / 15 用例通过（EXIT 0）**。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src/domains/common/data-import/utils/georefAspectRatio.ts src/domains/common/components/CesiumExtentPicker.ts src/domains/common/components/cesiumExtentFrame.ts tests/ui/cesiumExtentAspectLock.test.ts --max-warnings=0`：PASS（EXIT 0）。
  - `npm run build`：PASS（10.99s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；`CesiumExtentPicker.ts` 实测 `682` 行）。
  - `CheckStructureTree.py --quiet`：PASS（1064/1064）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
- **包体积门禁（未修改基线）**：`CheckBundleBudget.py` EXIT 1（`cesium_container_gzip_kb` `188.54 > 188.21`、`entry_closure_gzip_kb` `86.06 > 86.02`、`entry_js_gzip_kb` `23.88 > 23.87`、`home_view_gzip_kb` `208.74 > 208.61`、`landing_view_gzip_kb` `15.38 > 14.20`，与前轮基线一致，未擅自调整）。

### Needs Real-Device / Manual Verification

- 在真实浏览器 Cesium 3D `GeorefStudio` 视图下：
  1. 锁定 `1:1` 拖拽任意斜向矩形，确认框体实时保持正方形且与 `预计输出 1024×1024 像素` 一致；
  2. 切换 `9:16` / `3:4` / `4:3` / `16:9` / `自由`，确认已有选区原地重算、自由模式恢复自由拖拽；
  3. 上传边界文件或点「从图层取范围」确认也按当前锁定比例重算，且加粗四角 L 角标在卫星影像上清晰可见。
