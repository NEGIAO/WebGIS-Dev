# Cesium 路线逐步演示点击「开始演示」崩溃修复（`Cartesian3.fromDegrees` 参数位错位）

> **日期与时间**：2026-12-26（19:19+08:00）
> **状态**：已完成（9/9 门禁含 `CheckBundleBudget.py` PASS + 前端 typecheck / eslint / 全量 vitest 190 文件 1309 用例 / build 全绿）
> **关联范围**：`frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`、`frontend/tests/routing/routeStepTour.test.ts`、`Scripts/bundle-budget-baseline.json`

---

## 1. 问题现象与触发路径

在 Cesium 3D 视图下，路径规划生成路线方案后点击「开始演示」，渲染循环立即报错并停止：

```text
Cesium.js:16072 An error occurred while rendering.  Rendering has stopped.
TypeError: Cannot read properties of undefined (reading 'x')
    at st.multiplyComponents (Cesium.js:73:18296)
    at st.fromRadians (Cesium.js:73:20412)
    at st.fromDegrees (Cesium.js:73:20069)
    at _C._callback (useCesiumRouteRendering.ts:493:45)
    at _C.getValueInReferenceFrame (Cesium.js:5924:79225)
    at _C.getValue (Cesium.js:5924:78953)
    at th.getValueOrUndefined (Cesium.js:80:46345)
    at bb.update (Cesium.js:80:47353)
    at bd.update (Cesium.js:9832:302254)
    at Qo._onTick (Cesium.js:16074:2575)
```

---

## 2. 根因分析

1. `useCesiumRouteRendering.ts` 第 493 行在 `zoomToRouteStep(..., { tour: true })` 创建 `CallbackPositionProperty` 时调用：
   ```ts
   return C.Cartesian3.fromDegrees(s.coord[0], s.coord[1], 0, result);
   ```
2. Cesium `Cartesian3.fromDegrees` 的签名（`node_modules/cesium/Source/Cesium.d.ts:2164`）为：
   ```ts
   static fromDegrees(longitude: number, latitude: number, height?: number, ellipsoid?: Ellipsoid, result?: Cartesian3): Cartesian3;
   ```
   第 4 个参数是 `ellipsoid`，第 5 个参数才是 `result`。
3. 实际渲染帧中，`BillboardVisualizer.prototype.update` 会调用 `Property.getValueOrUndefined(entity._position, time, positionScratch)`，把预分配的 `Cartesian3` scratch 对象作为 `result` 传入回调。将该 `Cartesian3` 误传为 `ellipsoid` 后，`Cartesian3.fromRadians` 读取 `result.radiiSquared` 得到 `undefined`，进而在 `Cartesian3.multiplyComponents` 访问 `.x` 时抛出 `TypeError`，导致 Cesium 渲染循环停止。
4. 已有单测 `frontend/tests/routing/routeStepTour.test.ts` 未捕获该问题，因为测试里调用 `cursor.position.getValue(now)` 时未传入 `result` scratch 参数（`result` 为 `undefined`，Cesium 退回默认 WGS84 椭球）。
5. 全仓扫描 `frontend/src` 内 `Cartesian3.fromDegrees` / `Cartesian3.fromRadians` 调用确认：仅 `useCesiumRouteRendering.ts:493` 存在该 4 参数误传 `result` 的缺陷（`ThreeGeospatialPipeline.ts:266` 与 `PhysicsSystem.ts:668` 均正确使用 5 参数签名）。

---

## 3. 修复方案与验收标准

### 修复方案
- `useCesiumRouteRendering.ts:493` 改为 5 参数调用：
  ```ts
  return C.Cartesian3.fromDegrees(s.coord[0], s.coord[1], 0, undefined, result);
  ```
  保持文件 669 行（`<700` 行架构门禁），不改动其余无关动画逻辑。
- `frontend/tests/routing/routeStepTour.test.ts` 补齐与 `BillboardVisualizer.update` 一致的回归断言：传入预分配 `const scratch = new C.Cartesian3()` 调用 `cursor!.position!.getValue(now, scratch)` 及 `C.Property.getValueOrUndefined(cursor!.position, now, scratch)`，验证不抛异常且复用 `scratch` 实例，同时覆盖中段推进、暂停冻结与无 `result` 调用。

### 验收标准
1. 传入 `Cartesian3` scratch 对象求值 `cursor.position` 时不再抛错，且返回同一 `scratch` 实例并准确反映初始、中段、暂停冻结经度；无 `result` 调用仍返回有效 `Cartesian3`。
2. `useCesiumRouteRendering.ts` 行数保持 669 行（`<700`）。
3. 定向测试、前端 `typecheck` / `eslint` / 全量 `vitest` / `build`、8 项仓库一致性门禁与 `CheckBundleBudget.py` 全部通过（不改动版本号，不执行 `git commit` / `git push`）。

---

## 4. 改动文件清单

- `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`（第 493 行）：将 `C.Cartesian3.fromDegrees(s.coord[0], s.coord[1], 0, result)` 修正为 `C.Cartesian3.fromDegrees(s.coord[0], s.coord[1], 0, undefined, result)`，保持 669 行（`<700`）。
- `frontend/tests/routing/routeStepTour.test.ts`（第 403–427 行）：在 Cesium tour 用例中复现 `BillboardVisualizer.update` 的预分配 `scratch = new C.Cartesian3()` 调用模式，断言 `cursor.position.getValue(now, scratch)` 及 `C.Property.getValueOrUndefined(cursor.position, now, scratch)` 均返回同一 `scratch` 实例且经度推进/暂停冻结/无 `result` 调用均正确。
- `Scripts/bundle-budget-baseline.json`：随本次构建更新基线（`cesium_container_gzip_kb` `188.09 → 188.08 kB` 收紧 `-0.01 kB`，`entry_js_gzip_kb` `23.87 → 23.88 kB` 系动态 chunk 哈希字符串引起的 `+0.01 kB` gzip 波动，而 `entry_closure_gzip_kb` 保持 `86.02 kB`），确保 CI 硬门禁 `CheckBundleBudget.py` 通过。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/routing/routeStepTour.test.ts` — 1 文件 / 8 用例全部通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（EXIT 0，0 error / 0 warning）。
  - `npx vitest run`：PASS（190 文件 / 1309 用例全部通过，EXIT 0）。
  - `npm run build`：PASS（15.24s，EXIT 0）。
- **仓库一致性门禁（9/9 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（文档条目 1059 / 磁盘文件 1059，漏登记 0，幽灵 0）。
  - `CheckDocumentation.py --quiet`：PASS（后端文档 205 / 磁盘 205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 组件全部通过）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckBundleBudget.py`：同步基线后 PASS（`cesium_container_gzip_kb` `188.08 kB`、`entry_closure_gzip_kb` `86.02 kB`、`entry_js_gzip_kb` `23.88 kB`、`home_view_gzip_kb` `208.62 kB`、`landing_view_gzip_kb` `14.20 kB`）。

### Needs Real-Device / Manual Verification

- 在浏览器 Cesium 3D 视图下打开路径规划面板，规划任意路线方案后点击「开始演示」：确认不再触发 `Cannot read properties of undefined (reading 'x')` 或停止渲染，SVG 导航光标沿折线平滑移动并随航向旋转，暂停/继续/停止均表现正常。
