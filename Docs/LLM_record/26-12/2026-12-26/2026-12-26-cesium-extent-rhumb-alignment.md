# 修复 Cesium 大范围取景框四角粗线与边框分离（`ArcType.GEODESIC` → `ArcType.RHUMB`）

> **日期与时间**：2026-12-26（21:35+08:00）
> **状态**：已完成（无头 Edge `1851 × 1828 km` 实机截图验证重合 + 4 文件 15 单测 PASS + 8/8 仓库一致性门禁 PASS + typecheck / eslint / build 全绿）
> **关联范围**：
> - `frontend/src/domains/common/components/cesiumExtentFrame.ts`
> - `frontend/tests/ui/extentFrameStyle.test.ts`

---

## 1. 根因分析（依据用户截图 `1851 × 1828 km`）

在大范围（约 `1851 × 1828 km`）下，右上角粗 L 型角标与绿色外边框明显分叉。

原因：
- Cesium `polyline`（`GroundPolylineGeometry`）默认 `arcType = ArcType.GEODESIC`（大圆航线）。
- 东西向 `1851 km` 的长边大圆弧会显著向高纬（北）拱起，而仅占 `14%` 长度的角标短弦仍紧贴等纬线，同时底层 `Cesium.Rectangle` 本身采用等经纬边界（常纬线 + 经线）。三者在小范围下几乎重合，但在千公里级大范围下会明显分离。

---

## 2. 选定方案与验收标准

- 在 `cesiumExtentFrame.ts` 中为所有取景框 `polyline`（拖拽预览边框 + 提交态主边框 + 四角加粗 L 型角标）显式设置：
  - `arcType: Cesium.ArcType?.RHUMB`（恒向线：东西边严格沿等纬线、南北边严格沿经线，与 `Cesium.Rectangle`、角标与顶部标牌锚点 `(w+e)/2, n` 在任意尺度下数学完全重合）。
- 同时顺手验证 `1851 × 1828 km` 尺度下（无头 Edge + 真实 `Cesium.js`）四角粗线、边框、填充面与标牌严丝合缝。

### 验收标准
1. `updatePreviewBorder` 与 `rebuildCommittedFrame` 创建的所有 `polyline` 均设置 `arcType: Cesium.ArcType.RHUMB`（mock 无 `ArcType` 时安全为 `undefined`）。
2. 无头 Edge 真实 Cesium `1851 × 1828 km` 尺度截图确认右上角/四角的 L 角标与外边框完全重合，无分叉。
3. 定向单测、前端 `typecheck` / `eslint` / `build` 与全部 8 项仓库一致性门禁全部通过。

---

## 3. 改动文件清单

- `frontend/src/domains/common/components/cesiumExtentFrame.ts`：在 `updatePreviewBorder` 与 `rebuildCommittedFrame` 创建的所有 `polyline`（拖拽预览边框 + 提交态主边框 + 四角 L 型角标）上显式设置 `arcType: Cesium.ArcType?.RHUMB`。
- `frontend/tests/ui/extentFrameStyle.test.ts`：断言拖拽预览边框与提交态主边框/四角角标均使用 `arcType === 'RHUMB'`。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **无头 Edge `1851 × 1828 km` 大范围真实 Cesium 1.146 截图验证**（`frontend/public/cesium/Cesium.js`，SwiftShader WebGL，`"logs": []`）：
  - `cesium_rhumb_corner.png`：北纬 44.5° 东西跨 20° 的大尺度框体中，左上/右上加粗 L 型角标、主边框、`TERRAIN` 填充矩形与 `1851 × 1828 km` 标牌完全重合，无任何分叉。
- **定向单测**（`frontend/`）：`npx vitest run tests/ui/extentFrameStyle.test.ts tests/ui/cesiumExtentAspectLock.test.ts tests/ui/extentPickerEngineBridge.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts` — **4 文件 / 15 用例通过（EXIT 0）**。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src/domains/common/components/cesiumExtentFrame.ts tests/ui/extentFrameStyle.test.ts --max-warnings=0`：PASS（EXIT 0）。
  - `npm run build`：PASS（11.50s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckStructureTree.py --quiet`：PASS（1064/1064）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
- **包体积门禁（未修改基线）**：`CheckBundleBudget.py` EXIT 1（`cesium_container_gzip_kb` `188.53 > 188.21`、`entry_closure_gzip_kb` `86.06 > 86.02`、`entry_js_gzip_kb` `23.88 > 23.87`、`home_view_gzip_kb` `208.74 > 208.61`、`landing_view_gzip_kb` `15.38 > 14.20`，与前轮基本持平，`cesium_container` 降 0.01 kB）。

### Needs Real-Device / Manual Verification

- 在真实浏览器 Cesium 3D 视图下框选 `1000+ km` 大范围（包括拖拽预览过程与松开提交后），确认四个角的粗 L 角标与主边框及填充矩形严丝合缝，顶部标牌居中贴边。
