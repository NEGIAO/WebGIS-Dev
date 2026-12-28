# 2026-12-28 Cesium 复杂组合符号面填充与轮廓分离修复

## 现象与根因

截图反馈：在开启地形的 Cesium 场景中，复杂组合符号的面填充（红底矩形）与外轮廓（红色细线矩形）在透视视角下发生明显垂直分离，轮廓悬在填充上方。

定位根因（完整复现链路）：
1. `VECTOR_SOURCE_LOAD_OPTIONS` 使用 `{ clampToGround: false }` 加载矢量源，避免不可逆改写源几何；此时 Cesium `GeoJsonDataSource` 会给二维面设 `polygon.height = 0`，给三维坐标面设 `polygon.perPositionHeight = true`。
2. `useCesiumLayerAdapter.ts` 的默认表达同步（`bridge.sync()` → `applyCesiumEntityPresentation()`）先于 `useCesiumDataImport.ts` 的 `flush: 'post'` 贴地策略执行。
3. 编译面轮廓时，`cesiumEntityCompiler.ts` 对静态面创建了派生折线部件 `:portrayal:outline:{ringIndex}`，并将 `positions` 与 `clampToGround` 包装成 `new C.CallbackProperty(..., constant)`（此时 `constant === true`，因为源属性都是常量）。
   - Cesium `PolylineGeometryUpdater` 看到 `isConstant === true` 后，仅在创建时读取一次 `clampToGround`（此时为 `false`）与 `positions`（此时为 `height = 0` 或原三维坐标），并缓存进内部 `_clampToGround` / `_geometryOptions`；`CallbackProperty(..., true)` 不会随源 `polygon` 属性改变而触发 `definitionChanged`。
4. 紧接着 `vectorGroundStrategy.fit()` 将面改为贴地（`height = undefined`, `perPositionHeight = false`, `heightReference = CLAMP_TO_GROUND`）：
   - 原生 `entity.polygon` 立即转为 `GroundPrimitive` 贴合地形渲染；
   - 派生的 `:portrayal:outline:*` 折线仍停留在 `clampToGround = false` 的椭球面 `0m`（或原三维高程），导致填充与轮廓上下彻底分离！
5. 同理，后续切换地形开关、执行「贴合地形 / 恢复原始高程」或切换「拉伸字段」时，同样会触发轮廓与填充脱节；另外在 `clampToGround = true` 时未显式对齐 `classificationType` 与 `zIndex`。

## 修复方案

修改 `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`：
1. 在 `CompiledState` 中增加 `cleanups: Array<() => void>` 与 `outlineParts: Map<Cesium.Entity, Cesium.Entity[]>`，`clearParts()` 时统一摘除监听与旧派生部件（无监听器泄漏）。
2. 抽取 `syncPolygonOutlineParts(...)` 辅助函数：
   - 计算当前 `polygonTopSurface` 与 `polygonRings`；
   - **静态面**：直接传具体 `positions`、`clampToGround`、`classificationType`（贴地面对齐 `polygon.classificationType` 并设 `zIndex: 2`，非贴地面保持 `zIndex: undefined` 以避免 Cesium 告警），不再使用不会触发 `definitionChanged` 的 `CallbackProperty(..., true)`；
   - **动态面**：保持 `positions` 动态 `CallbackProperty(..., false)`，同时保持 `clampToGround` 为常量布尔值（遵循 Cesium `PolylineGeometryUpdater` 仅对常量 `clampToGround` 开启贴地的契约）；
   - **`terrainReference === true`**：清理 `:portrayal:outline:*` 派生部件并回退到原生 `polygon.outline = true`；切换回非 `terrainReference` 时自动恢复派生宽描边并关闭原生 `polygon.outline`。
3. 订阅 `entity.polygon.definitionChanged`（仅响应 `hierarchy` / `height` / `extrudedHeight` / `perPositionHeight` / `heightReference` / `extrudedHeightReference` / `classificationType` 变更，加防重入保护），确保 `vectorGroundStrategy.fit()`（含异步 250 实体分批）、`resetTerrainFit()`、地形开关切换及右键拉伸字段切换后，填充与轮廓始终同步在同一表面。

## 验收标准

1. 使用真实 Cesium `PolygonGeometryUpdater` 与 `PolylineGeometryUpdater` 验证：在 `bridge.sync()` 先于 `vectorGroundStrategy.fit()` 执行（以及反向从贴地切回 `height = 0` / 切换为 `RELATIVE_TO_GROUND` 拉伸面）后，`polygon` 的 `onTerrain` 与 `:portrayal:outline:0` 的 `clampToGround` 始终一致且顶点与顶部高程一致。
2. 现有 `groundPlacementStyleReplay.test.ts` 与 `cesiumPresentation.test.ts` 全部通过。
3. `typecheck`、`eslint` 与架构/结构树门禁通过。

## 验证结果

### Automated Verified
- `python Scripts/CheckArchGuardrails.py --quiet`: 通过（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
- `python Scripts/CheckDomainDeps.py frontend/src`: 通过（TOTAL: 0）
- `cd frontend && npm run typecheck`: 通过（退出码 0）
- `cd frontend && npx eslint src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts --max-warnings=0`: 通过（退出码 0，0 warnings）
- `cd frontend && npx vitest run`（4 组符号化测试套件）: `4 passed / 42 passed`
  - `tests/portrayal/groundPlacementStyleReplay.test.ts` (6 tests，含新增 `keeps derived polygon outline aligned with fill across clampToGround, reset, and extrusion transitions`)
  - `tests/portrayal/cesiumPresentation.test.ts` (19 tests)
  - `tests/portrayal/renderingRegressions.test.ts` (6 tests)
  - `tests/portrayal/cesiumLayerNameLabels.test.ts` (11 tests)

### Needs Real-Device / Manual Verification
- 在开启地形的 Cesium 场景中重新加载截图中的红底面图层并切换复杂组合符号模板（如预警红/水系蓝/生态绿），确认轮廓与填充紧密贴合在同一地形表面、不再出现垂直悬空分离。
- 在该图层上执行「贴合地形 / 恢复原始高程 / 切换地形开关 / 切换拉伸字段」，确认轮廓与填充始终同步。
