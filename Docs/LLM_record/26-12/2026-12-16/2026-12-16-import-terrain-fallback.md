# 2026-12-16 导入贴地失败 / 高度异常为 0 时自动关闭真实地形并消息提醒

## 日期与时间

2026-12-16 13:55（UTC+8）

## 任务等级

L2 常规（Bug 修复 + 防御性逻辑：新增纯函数判定模块、扩展 `useCesiumDataImport` 与 `CesiumContainer` 装配、补充测试与文档；不动目录/依赖/配置架构/DB）

> **版本说明**：当前 HEAD 仍为 V3.7.37，V3.7.38 整批改动尚未提交（工作区/暂存区）。本次修复并入同一未发布批次 V3.7.38，不单独递增版本号。

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：开启真实地形后导入数据，偶尔出现数据没有贴地、贴地失败，或高度落到 0 m（TOC 基座海拔/底部高度显示为 0），数据沉到地形以下或悬浮在椭球面 0 m，看起来像「导入失败 / 没反应」。
- **根本原因**：
  1. `useCesiumDataImport.ts` 的 `loadedDataSources` watcher 对每条新记录执行 `void applyOnImport(...)`，**返回值被直接丢弃**：`GROUND_REASON` 的失败原因（`sample-failed` / `insufficient-terrain-samples` / `terrain-relief` / `offset-out-of-range` 等）与矢量 `detail.clamped === 0` 都没有进入任何兜底或提示路径。
  2. 真实地形服务异常（例如天地图地形 tk 缺失/失效、高程瓦片解码失败或低层级占位返回 0）时，`sampleTerrainBatch` 可能得到全 0 或不足的有效采样；3D Tiles 配准失败会保留原始位置，原始底部高度为 0 或地形全 0 时 `currentBaseHeight` 落为 0；坐标回注 3D Tiles（`georeferenced: true`）跳过配准且 `altitude_m` 默认 0 时同样停在 0 m。
  3. 既有约定 `tilesetLoader.ts` 头部写明「解析/采样失败时保持原位并提示手动滑杆，不做全局性副作用（不关地形）」，缺少「地形疑似异常时切回平面地形」的用户可见降级路径。
- **受影响模块**：`frontend/src/domains/cesium/composables/terrain/`（新增判定模块）、`dataImport/useCesiumDataImport.ts`（导入贴地结果捕获与兜底）、`components/CesiumContainer.ts`（注入关闭地形回调，同步工具栏地形选择）、测试与文档。后端、部署面、配置 key 零触碰。

## 候选方案对比 → 选定方案

1. **在 `tilesetTerrainFit` 内把「高度 0」当采样失败哨兵**：违背 V3.7.35 已确立的「合法海平面 0 m 必须参与计算」契约（`terrainGroundPlacement.test.ts` 有专项用例），且会误伤真实海平面数据。**否决**。
2. **只在 `fitTilesetToTerrain` 里多发一条 warning**：数据仍停在 0 m / 被地形遮挡，用户仍需手动找地形开关。**否决**。
3. **导入编排层统一判定 + 主动关闭真实地形 + 可见消息（选定）**：
   - 新增纯函数模块 `terrain/importTerrainFallback.ts`：`evaluateImportTerrainFallback(record, result)` 统一判定三类信号——① `applyOnImport` 失败且原因非良性（排除 `ok/unsupported/terrain-off/deferred/stale-operation/georeferenced`）；② 矢量 `ok` 但 `total > 0 && clamped === 0`（没有任何实体真正贴地）；③ 3D Tiles 结果高度 `|h| ≤ 0.01 m`（覆盖地形全 0、配准失败保留 0 m、坐标回注 `altitude_m=0`）。
   - `useCesiumDataImport` 的 watcher 改为捕获 `applyOnImport` 的 Promise 结果（含异常兜底），仅在「当前仍为真实地形 + provider 未变 + 记录仍在场景中」时判定；命中后调用宿主注入的 `disableTerrain()` 把 `activeTerrain` 切到 `ellipsoid`（平面地形），并 `message.warning(..., { closable: true, duration: 8000 })` 提示。
   - 关闭地形后既有的 `terrainProviderChanged → reapplyAllOnTerrainChange` 会自动把 3D Tiles 复位到原始矩阵、矢量解除 clamp，形成完整降级闭环。
   - 明确边界：glTF 的 `modelHeightOffset === 0` 是 `CLAMP_TO_GROUND` 正常语义，不做 0 m 判定；地形本就关闭（椭球）时不做任何切换与提示。

## 影响范围

Cesium 3D 数据导入后的贴地兜底链路（矢量 / 3D Tiles / glTF 的 `applyOnImport` 结果处理）、工具栏地形选择状态（可能被自动切到「平面地形」）、消息提示。不改贴地算法、不改 `fitTilesetToTerrain` 的 0 m 合法性、不改地形采样与重贴契约。

## Mermaid（§2.9：≥3 文件协同）

```mermaid
flowchart LR
    W[useCesiumDataImport<br/>loadedDataSources watcher] -->|applyOnImport| R[GroundResult]
    R --> G[evaluateImportTerrainFallback<br/>importTerrainFallback.ts]
    G -->|ground-failed: 非良性失败原因 / 矢量 clamped=0| D{真实地形仍开启?}
    G -->|zero-height: 3D Tiles 高度≈0 m| D
    D -->|否| N[不处理]
    D -->|是| C[disableTerrain 回调<br/>CesiumContainer]
    C --> T[activeTerrain = ellipsoid<br/>useCesiumLayers watch → applyTerrain]
    T --> P[terrainProviderChanged<br/>reapplyAllOnTerrainChange 复位]
    C --> M[message.warning 可关闭 8s]
    W -->|provider 已变 / 记录已移除| N
```

## 修改内容

1. 新增 `frontend/src/domains/cesium/composables/terrain/importTerrainFallback.ts`：导出 `ABNORMAL_ZERO_HEIGHT_EPSILON`（0.01 m）、`readImportHeightMeters()`、`evaluateImportTerrainFallback()`；统一判定贴地失败（非良性 `GROUND_REASON`）、矢量无静态实体贴地（`total > 0 && clamped === 0 && total > dynamic`）与 3D Tiles 高度异常为 0（含 `georeferenced` 但 `altitude_m=0`）；`stale-operation` 结果不参与后续判定，`georeferenced` 跳过本身不算失败，逐顶点贴合成功（`fitResidual.conform`）不算 0 m 异常，glTF `modelHeightOffset=0` 不算高度异常。
2. 修改 `frontend/src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy.ts`：`fit` 结果 `detail` 增加 `dynamic` 计数（时间动态实体不参与贴地，供降级判定排除 CZML 轨迹等误报）。
3. 修改 `frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts`：选项新增 `disableTerrain?: () => boolean`；`loadedDataSources` watcher 不再丢弃 `applyOnImport` 结果，改为 `.then` 捕获并 `.catch` 兜底；新增 `handleImportGroundResult()`，仅当 `viewer.terrainProvider` 未变、当前仍为真实地形、记录仍在 `loadedDataSources` 时判定；命中后调用 `disableTerrain()`（返回 true 才提示），并 `message.warning(..., { closable: true, duration: 8000 })`，同时在控制台输出 `[贴地] 导入贴地异常，已自动关闭真实地形` 诊断日志。
4. 修改 `frontend/src/domains/cesium/components/CesiumContainer.ts`：向 `useCesiumDataImport` 注入 `disableTerrain` 回调，把 `this.activeTerrain.value` 置为 `'ellipsoid'`（已是椭球返回 false）；`useCesiumLayers` 的 `activeTerrain` watch 随之调用 `applyTerrain('ellipsoid')`，同步工具栏地形选择，并触发既有 `terrainProviderChanged → reapplyAllOnTerrainChange` 复位 3D Tiles 原始矩阵与矢量 clamp。
5. 新增 `frontend/tests/cesium/importTerrainFallback.test.ts`（8 用例）：纯函数覆盖失败原因、良性跳过、`stale-operation`、3D Tiles 0 m（含坐标回注）、逐顶点贴合 0 m、矢量 `clamped=0`、纯动态实体不触发、glTF offset 0；集成覆盖坐标回注 0 m 触发、矢量无贴地触发、纯动态矢量不触发、正常矢量不触发、椭球地形不触发。
6. 文档：`frontend-structure.md` 新增 `importTerrainFallback.ts` 条目并更新 `useCesiumDataImport.ts` / `CesiumContainer.ts` / `vectorGroundStrategy.ts` 注释；`project-structure.md` 登记本日志；`README.md` V3.7.38 行与 `CHANGELOG.md` V3.7.38 条目补充本次修复；架构文档 `cesium-rendering-and-ground-placement.md` 补导入贴地异常降级契约；新增本日志。

## 修改原因

真实地形服务异常或配准失败时，导入数据落到 0 m 或被地形遮挡，且 `applyOnImport` 的失败结果此前被静默丢弃；需要在导入编排层做统一兜底：主动切回平面地形保证数据可见，并用可关闭的 warning 明确告知用户可在工具栏重新开启地形。

## 解决方案（实施步骤）

1. 先写本日志分析链与 Mermaid，再动代码。
2. 新增 `frontend/src/domains/cesium/composables/terrain/importTerrainFallback.ts`（纯函数判定 + 常量 + 类型）。
3. 修改 `useCesiumDataImport.ts`：选项新增 `disableTerrain?: () => boolean`；捕获 `applyOnImport` 结果并在当前地形仍开启时执行判定、关闭地形与消息提醒。
4. 修改 `CesiumContainer.ts`：注入 `disableTerrain` 回调（`this.activeTerrain.value = 'ellipsoid'`，已是椭球返回 false）。
5. 新增 `frontend/tests/cesium/importTerrainFallback.test.ts`：纯函数全部分支 + `useCesiumDataImport` 集成（坐标回注 0 m、矢量 clamped=0、正常导入不触发、椭球不触发）。
6. 更新结构树、README/CHANGELOG、架构文档、项目结构日志树；运行测试、类型检查、ESLint 与门禁。

## 性能指标

未实测（纯导入后一次性判定与回调，无逐帧开销）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/cesium/importTerrainFallback.test.ts`：**8 passed**（纯函数 4 组 + 集成 4 组，含动态实体排除与 `fitResidual.conform` 排除）。
- `npx vitest run tests/cesium/importTerrainFallback.test.ts tests/cesium/terrainGroundPlacement.test.ts tests/cesium/tilesetTerrainFitSafety.test.ts tests/cesium/tilesetTerrainConform.test.ts tests/cesium/importPipeline.test.ts tests/cesium/georefTilesetImport.test.ts`：**6 文件 69 passed**（既有贴地/导入/回注/安全回归无回归）。
- `npx vitest run`（全量）：**95 文件通过 / 1 失败，737 passed / 1 failed**；唯一失败为 HEAD 存量 `tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言（与本次无关，未越权修改）。
- `npx vue-tsc --noEmit`：通过；改动与新增文件 `eslint`：通过。
- 门禁：`CheckStructureTree.py` ✅ 909/909、`CheckConfigRegistry.py` ✅、`CheckVersionConsistency.py` ✅ V3.7.38、`CheckDocumentation.py` ✅、`CheckDomainDeps.py` ✅ 0、`CheckVueParadigm.py` ✅、`CheckUiConventions.py` ✅、`backend/scripts/check_app_import.py` ✅ 137 路由；`git diff --check` 通过；红线扫描仅命中已知假阳性 `maxRayDist`（`maxRayDistance`），`deploy/.env` 基线未被破坏。

### 待用户实机验证

1. 开启真实地形（天地图地形）后导入一个底部高度为 0 m 的 3D Tiles（或坐标回注 3D Tiles 且 `altitude_m=0`）：应弹出可关闭的 warning（含「高度异常为 0 m，已自动关闭真实地形…」），工具栏地形自动变为「平面地形」，图层在地表 0 m 可见；重新选择地形后可恢复真实地形。
2. 临时让地形服务不可用（如清空天地图 tk）后导入普通 3D Tiles：应命中贴地失败/采样不足并自动切平面地形、弹 warning；导入普通 GeoJSON/KML 矢量应看到贴地成功不触发降级。
3. 关闭真实地形（已是平面地形）再导入上述 0 m 数据：不应重复切换或弹出降级 warning。
4. 导入带高程偏移的 glTF（offset 0 或 >0）与正常矢量：不应误触发降级；工具栏地形保持不变。
5. 确认自动关闭地形后既有 `地形已关闭，N 个图层已恢复原始高程` 行为正常，TOC 滑杆与图层显示无异常。

## 变更文件清单

- 新增 `frontend/src/domains/cesium/composables/terrain/importTerrainFallback.ts`：导入贴地失败/高度异常 0 m 判定纯函数。
- 修改 `frontend/src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy.ts`：fit detail 增加 `dynamic` 计数供降级判定排除动态实体。
- 修改 `frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts`：捕获 `applyOnImport` 结果并在异常时关闭地形与提示。
- 修改 `frontend/src/domains/cesium/components/CesiumContainer.ts`：注入 `disableTerrain` 回调切换 `activeTerrain`。
- 新增 `frontend/tests/cesium/importTerrainFallback.test.ts`：判定纯函数与导入编排集成回归。
- 修改 `Docs/Guide/frontend-structure.md`：登记新文件与注释更新。
- 修改 `Docs/Guide/project-structure.md`：登记本日志。
- 修改 `README.md`：V3.7.38 版本行补充本次修复（版本号不变）。
- 修改 `Docs/Guide/CHANGELOG.md`：V3.7.38 条目补充「导入贴地异常自动降级」与日志链接。
- 修改 `Docs/Architecture/cesium-rendering-and-ground-placement.md`：补充导入贴地异常降级契约。
- 新增 `Docs/LLM_record/26-12/2026-12-16/2026-12-16-import-terrain-fallback.md`：本日志。

## 遗留与风险

- 判定属于启发式兜底：真实海平面（地形与数据底部均为 0 m）也会命中 `zero-height` 并切到平面地形；因平面地形在 0 m 处与真实海平面视觉一致，且提示明确可重新开启，按用户要求接受该取舍。
- glTF 的 `modelHeightOffset === 0` 是 `CLAMP_TO_GROUND` 正常语义，未纳入 0 m 判定；若未来需要识别「地形全 0 导致模型贴在椭球面」，需在模型策略中显式采样并回填实际地面高度。
- 矢量在真实地形全 0 时仍会 clamp 到 0 m（`clamped > 0`），无法仅凭 `clamped` 计数识别；当前依赖贴地失败原因与 3D Tiles 高度 0 信号，必要时后续可增加地形采样有效性检查。
- 沙盒无真实地形服务与高德/天地图凭证，真实瓦片/地形下的行为未实机验证（已列入「待用户实机验证」）。
- 本批 V3.7.38 仍未提交（HEAD V3.7.37），本次修复并入同一批次，未新增版本号；若用户希望单独发版可改为 V3.7.39。
