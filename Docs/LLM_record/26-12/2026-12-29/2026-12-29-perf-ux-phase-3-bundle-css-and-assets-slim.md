# Phase 3 性能与体验优化执行日志：包体积瘦身、CSS 拆分、资源提示与资产清理

> 日期：2026-12-29
> 阶段范围：`P3.1` → `P3.5`（[`phase-3-bundle-css-and-assets-slim.md`](../../../TODO/perf-ux-2026-12/phase-3-bundle-css-and-assets-slim.md)）
> 所属总纲：[`2026-12-29-performance-ux-optimization-master-plan.md`](../../../TODO/2026-12-29-performance-ux-optimization-master-plan.md)
> 执行基线：HEAD `5686fe15f`（Phase 1 已提交）+ 工作区未提交的 Phase 2 已验证改动（保留，不回退）

## 一、目标与永久锁定红线

- **目标**：依次完成 `P3.1`–`P3.5`，压低全路由阻塞 CSS（`index-*.css`）、拆解 `HomeView` 与 `CesiumContainer` 静态重链闭包、优化 `index.html` 资源提示与死图/WebP/缓存头、延后 `min-enhanced.js` SDK 注入、精简同步 `locales/core` 并解耦 `/register` 对 `axios`（`client-*.js`）的静态依赖。
- **永久锁定红线（绝不修改/违背）**：
  1. `frontend/public/min-enhanced.js` 中 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 原样保持，不加 `.crossOrigin`；仅改 `./min-enhanced.js` 相对路径与延后至 `window.load` + `requestIdleCallback`（降级 `setTimeout(..., 1500)`）注入两段 SDK。
  2. `frontend/src/domains/ol/layer/composables/useTileHDRendering.ts` 默认值保持 `true`。
  3. `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts` 保持 `debugShowFramesPerSecond = true` 常开。
  4. 严禁删除 `frontend/public/demo/*`；严禁修改 `frontend/vite.config.ts` 自动分包策略；严禁运行 `CheckBundleBudget.py --update`；严禁 `git push`；严禁触碰 HF Space 红线。
  5. 严守前端三域单向依赖（`common` 不引 `ol`/`cesium`，`ol` 与 `cesium` 不互引），保持 `FE SCC=0`、`barrels=7/7`、`TS>700 <= 23`（注意 `CesiumContainer.ts` 684 行、`useCesiumDataImport.ts` 700 行、`useCesiumDrawMeasure.ts` 691 行）。

## 二、执行前基线快照（Phase 2 收口实测）

- `npm run typecheck` / `npx eslint src --max-warnings=0` / `npx vitest run`（209 files, 1431 tests）/ `npm run build`（9.87s）全绿
- `CheckBundleBudget.py`（只读）：
  - `entry_closure_gzip_kb = 84.43 kB`（基线 `83.96`，`+0.47` OK）
  - `landing_view_closure_gzip_kb = 113.12 kB`（基线 `113.18`，`-0.06` TIGHTEN）
  - `entry_js_gzip_kb = 83.80 kB`（基线 `83.33`，WARN）
  - `home_view_closure_gzip_kb = 582.43 kB`（基线 `577.31`，`+5.12` FAIL — 本阶段 `P3.2` 主攻）
  - `cesium_container_closure_gzip_kb = 846.53 kB`（基线 `833.84`，`+12.69` FAIL — 本阶段 `P3.3` 主攻）
- `index-*.css`（基线审计）：`66.61 KB raw / 13.73 KB gz`

## 三、分项设计与验收标准

1. **`P3.1` 拆分 4 份仅 `/home` 使用的全局阻塞 CSS**
   - `App.vue` 仅保留 `theme.css`、`skeleton.css` 与全局 `html, body, #app` 规则。
   - `HomeView.vue` 新增非 scoped `<style>` 块（位于 `<style scoped>` 之前），按 `ui-panel-theme.css` → `tool-panel-theme.css` → `toc-theme.css` 顺序导入（注：对照子文档确保层叠顺序与原 `App.vue` 一致）。
   - `FloatingAccountPanel.vue` 新增非 scoped `<style>` 块导入 `user-center-theme.css`（已全仓确认 `uc-*` 仅在账号面板相关组件使用）。
   - 验收：`dist/assets/index-*.css` 体积大幅下降至仅含 `theme`+`skeleton`+`App`。

2. **`P3.2` 拆解 `HomeView` 静态闭包**
   - `FloatingAccountPanel` 改 `defineResilientAsync` + `v-if="hasOpenedAccountPanel || isAccountPanelOpen"`；`MagicCursor` 改 `defineAsyncComponent` + `v-if="isMagicMode"`。
   - 新增 `frontend/src/domains/common/layer-tree/utils/vectorLayerGuard.ts`（`isVectorManagedLayer`），`layerExportService.ts` 原地 re-export；`useMapLayerAndRoutePipeline.ts` 改从 `vectorLayerGuard.ts` 导入；`useMapContainerActions.ts` 改为导出调用时动态 `import()` `layerExportService`。
   - `useLayerCrsRedeclare.ts` 内部动态 `import()` `crs-engine` 与 `crsUtils`（切断 `proj4` 静态依赖）。
   - `MapContainer.ts`、`useLayerControlHandlers.ts`、`olRemoteServiceAdapter.ts` 改深导入 `@ol/tile-source/*`（保留 `index.ts` barrel 不动以守住 `barrels=7/7`），并动态导入 `autoTileSource`、`WMTSCapabilities`、`ol/source/WMTS` + `wmtsSource`、`VectorTileLayer` + `vectorTileStyleAdapter`。
   - `useMapLayerAndRoutePipeline.ts` 将 `useSpatialAnalysis`、`useRouteRendering`、`useDistrictManager` 改为首次调用惰性创建；核查 `MapCommandBus` 在 `useHomeEngineSwitch.ts` 中的同步 `provide` 契约，必要时仅保持轻量路由器或按需加载（禁止循环依赖）。
   - 验收：`FE SCC=0`、`barrels=7/7`、全量单测与门禁通过，`home_view_closure_gzip_kb` 显著低于 `577.31 kB`。

3. **`P3.3` 拆解 `CesiumContainer` 静态闭包**
   - `CesiumContainer.ts` / `.vue` 将 `FengShuiCompassSvg`、`PalaceExplanationPanel`（补 `v-if="compassStore.selectedPalace"`）、`CesiumToolPanel` 改 `defineAsyncComponent`。
   - `useCesiumDataImport.ts` 将 7 个格式 loader、`tabularParser`、`crsUtils`、`confirmLargeFileImport` 改按需动态 `import()`；本地定义 `TILESET_JSON_INDICATOR = 'tileset.json'` 并直接从 `./loaders/tileset/tilesetMaterial` 导入 `MATERIAL_MODES, applyTilesetMaterial`。
   - `decodeWorkerPool.ts` 增加 `registerTerrainDecodePoolCleanup` / `destroyRegisteredTerrainDecodePools`；`GeoTerrainProvider.ts` 首次建池时注册销毁回调；`terrainManager.ts` 动态导入 `GeoTerrainProvider`（先核查调用方是否兼容 Promise）；`useCesiumBootstrap.ts` 改调 `destroyRegisteredTerrainDecodePools()`。
   - 严守文件行数：`CesiumContainer.ts ≤ 700`、`useCesiumDataImport.ts ≤ 700`。
   - 验收：`compassAnalysisSession`、`lil-gui`、`pako` 不再位于 `CesiumContainer` 静态依赖列表，闭包显著下降。

4. **`P3.4` `index.html` 资源提示、WebP、死图清理、`_headers` 与延后 `min-enhanced.js`**
   - Pillow 将 `d-bg2_1.png` 转为高质量透明 `d-bg2_1.webp`，更新 `useRingPatternStyle.ts`，删除旧 PNG。
   - 全局二次确认零引用后删除 `raw.png`、`d-bg2_1-mobile_old.png`、`院徽.webp`（不动 `frontend/public/demo/*`）。
   - `index.html` 移除 `d-bg2_1.png` preload；补 `preconnect` / `dns-prefetch`；改 `./min-enhanced.js`。
   - `frontend/public/_headers` 保留既有安全头，补 `/assets/*`、`/cesium/*`、`/images/*` 的 `Cache-Control`。
   - `frontend/public/min-enhanced.js` 延后两段 SDK 注入至 `window.load` + `requestIdleCallback`（降级 `setTimeout(..., 1500)`），锁定开关原样保留。

5. **`P3.5` 精简同步 `locales/core` 与解耦 `/register` 对 `axios` 的静态依赖**
   - 将 `importCrs*` / `importLarge*` 文案从 `locales/core/{zh-CN,en-US}.ts` 迁入 `locales/{zh-CN,en-US}/misc.ts` 的 `common` 下（1:1 对齐），调用前确保 `await loadLocaleMessages()`。
   - `RegisterView.ts` 动态导入 `apiLocationTrackVisit`，并在 `launchDeferredGisWarmup` 回调中预热 `loadHomeView()`。
   - `TurnstileWidget.ts` 用原生 `fetch`（带 inflight/cache 去重与异常清缓存）替代静态 `apiGetPublicConfig`。
   - 新增 `frontend/tests/perf/phase3BundleSlimGuards.test.ts` 固化关键瘦身守卫。

## 四、追加深挖收口（Step A/B）

在首轮 `P3.1`–`P3.5` 完成且 5 项预算全转 `TIGHTEN` 后，通过只读 `dist` 闭包审计继续切断了剩余两条静态重链：
- **Cesium 侧**：`useCesiumCrsRedeclare.ts` 动态导入 `crsUtils`/`geojsonLoader`；`rasterNoData.ts` 动态导入 `rasterColorRamp`/`crsUtils`/`rasterReproject`/`geoTiffUtils`；`dataSourceDisplay.ts`、`customIonLayer.ts`、`tilesetGroundStrategy.ts` 改深导入 `loaders/tileset/tilesetMaterial` / `tilesetTerrainFit`；`useCesiumLayerAdapter.ts` 改 `import type` 并在 KML/KMZ 分支动态导入 `styledKmlExport`。直接将 `CesiumContainer` 从 31 chunks（776.37 KB gz）进一步压至 **25 chunks（706.99 KB gz，−69.38 KB gz）**，完全清除 `crs-engine`、`proj4`、`crsConfirm`、`styledKmlExport`、`rasterColorRamp`。
- **OL 侧**：`wmtsSource.ts` 动态导入 `ol/format/WMTSCapabilities`；9 个静态调用方（`basemapLayerFactory`、`useBasemapLayerBootstrap`、`useBasemapSelectionWatcher`、`useBasemapStateManagement`、`useBasemapSwipe`、`useMapBasemapPipeline`、`useMapBootstrap`、`useServiceFeatureIdentify`、`nonStandardAdapters`）与 `createOlSource.ts` 全部切换至 `@ol/tile-source/*` 深导入，`MapContainer.ts` 改深导入 `@ol/basemap/constants/basemapResolver`（保留原 barrel 文件不变以守住 `barrels=7/7`）。
- 同步在 `frontend/tests/perf/phase3BundleSlimGuards.test.ts` 补充对应守卫断言。

## 五、实测验证结果

### Automated Verified

- **类型与 Lint**：`cd frontend; npm run typecheck` 通过；`npx eslint src --max-warnings=0` 通过。
- **单元测试**：`npx vitest run` **210/210 文件、1437/1437 用例全部通过**（14.24s）。首轮 `tests/data-import/largeFileConfirm.test.ts` 2 条因异步语言包首次加载超过 40ms 断言窗口失败，补 `beforeAll(() => loadLocaleMessages())` 后通过。
- **生产构建**：`npm run build` 通过（15.31s）。注：仍有非致命 `[INEFFECTIVE_DYNAMIC_IMPORT]` 提示（来自 `tile-source/index.ts` barrel 与 `basemapLayerFactory`/`dataSourceOps`/`gltfReposition` 等静态引用方，保留原 barrel 不变以维持 `barrels=7/7`）。
- **包体积门禁（只读 `python Scripts/CheckBundleBudget.py`，未执行 `--update`）**：**PASS（5/5 全为 `TIGHTEN`）**：

| 指标 / 产物 | Phase 2 / 审计基线 | Phase 3 实测 | 对比原基线 / 关键变化 |
|---|---:|---:|---|
| `index-*.css`（全路由阻塞） | 66.61 KB raw / 13.73 KB gz | **32.26 KB raw / 7.68 KB gz** | **−34.35 KB raw（−51.6%）/ −6.05 KB gz**；账号中心 `FloatingAccountPanel-*.css`（30.75 KB raw）随弹窗按需加载 |
| `entry` 闭包（2 chunks） | 84.43 kB gz（基线 83.96） | **81.73 kB gz**（219.71 KB raw） | **−2.23 kB `TIGHTEN`**（较 Phase 2 **−2.70 kB**） |
| `entry_js` 单分片 | 83.80 kB gz（基线 83.33） | **81.09 kB gz**（218.54 KB raw） | **−2.24 kB `TIGHTEN`**（较 Phase 2 **−2.71 kB**） |
| `LandingView` 闭包（21 chunks） | 113.12 kB gz（基线 113.18） | **110.52 kB gz**（303.12 KB raw） | **−2.66 kB `TIGHTEN`** |
| `RegisterView` 闭包（20 chunks） | 362.69 KB raw / 131.12 KB gz | **284.57 KB raw / 102.50 KB gz** | **−78.12 KB raw / −28.62 KB gz**；**不含 `client-*.js`/`axios`** |
| `HomeView` 闭包（13 chunks） | 582.43 kB gz（基线 577.31） | **511.75 kB gz**（1,676.27 KB raw） | **−65.56 kB `TIGHTEN`**（较 Phase 2 **−70.68 kB gz**） |
| `CesiumContainer` 闭包（25 chunks，原 52） | 846.53 kB gz（基线 833.84） | **706.99 kB gz**（2,288.87 KB raw） | **−126.85 kB `TIGHTEN`**（较 Phase 2 **−139.54 kB gz**）；**零 `compassAnalysisSession`/`lil-gui`/`pako`/`proj4`/`crs-engine`** |

- **静态资产实测**：
  - `d-bg2_1.png`（原 `MODE: P`，64,260 B；测试 lossy `q90` 反增至 82,288 B）改用无损 RGBA WebP `d-bg2_1.webp`：**53,156 B（−17.3%）**。
  - 删除 3 张零引用死图：`raw.png`、`d-bg2_1-mobile_old.png`、`院徽.webp`（共 ~320 KB）；`frontend/public/demo/*` 保持未动。
- **全套仓库门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：FE 1093/1093 · BE 207/207 · TODO 47/47（漏登记 0 / 幽灵 0）
  - `CheckDocumentation.py --quiet`：PASS
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：92/92 PASS
  - `CheckUiConventions.py`：PASS（z-index 0 / select 0 / svg 12 / hex 169）
  - `CheckVersionConsistency.py`：`V3.7.62` OK
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
- **永久锁定红线复核**：
  - `useTileHDRendering.ts`：`git diff` 为空（默认值仍为 `true`）。
  - `useCesiumBootstrap.ts:495`：`viewer.scene.debugShowFramesPerSecond = true;` 原样保留。
  - `frontend/public/min-enhanced.js`：`hashMode: true`、`screenRecord: true`、`sendSpaPv: true` 均原样保留，无 `.crossOrigin =`。
  - `frontend/public/demo/*`：`git status -s` 为空。

### Needs Real-Device / Manual Verification

- [ ] `/`, `/register`, `/#/home` 三个路由的各面板、TOC 与账号中心样式无错位、无闪白。
- [ ] 根路径与子路径（如 GitHub Pages）部署下 `./min-enhanced.js` 在 `window.load` 空闲期正常上报，`screenRecord` / `sendSpaPv` 保持生效。
- [ ] 3D 导入各格式（GeoJSON/KML/SHP/GLB/CZML/GeoTIFF/3D Tiles）、CRS 重声明、NoData/色带重算、KML/KMZ 导出、风水罗盘及工具箱面板真机交互正常。
- [ ] 由 CI workflow 按实测值收紧 `Scripts/bundle-budget-baseline.json`（本地严禁 `--update`）。
