# Phase 3：包体积瘦身、CSS 拆分、资源提示与资产清理

> 状态：✅ 已完成
> 所属总纲：[`../2026-12-29-performance-ux-optimization-master-plan.md`](../2026-12-29-performance-ux-optimization-master-plan.md)
> 推荐模型：`Orchestrator (Neon)` 或 `Gemini 4 Neon (High)`
> 预期收益：`HomeView` 闭包减 **150–250 KB gz**（现 579.22 KB gz）；`CesiumContainer` 减 **180–250 KB raw**（现 841.37 KB gz）；`/` 与 `/register` 阻塞 CSS 砍 **58.57 KB raw（−68%）**；清理 **320 KB** 死图

---

## 本阶段锁定红线

- **51.la 配置锁定**：`frontend/public/min-enhanced.js` 必须保持 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 原样不变；仅允许修复相对路径 `./min-enhanced.js` 并延后 SDK 注入至 `window.load` + `requestIdleCallback`。
- **禁止删除 `frontend/public/demo/*`**：已被案例文档与单测引用，严禁触碰。
- **禁止修改 `vite.config.ts` 分包策略**：保留 rolldown 1.5 默认自动分组，禁止手写 `manualChunks` / `codeSplitting.groups`。
- **包体积基线只读**：本地**禁止**执行 `python Scripts/CheckBundleBudget.py --update`，只运行只读检查并把前后 gzip 实测数字记录进日志（由 CI 另行收紧基线）。
- **结构树同步**：删除 dead images、新增拆出的微小 helper 文件均须同步 `Docs/Guide/frontend-structure.md`（若在 `src/` 下）并核对零残留引用。

---

## 子任务清单

### - [x] `P3.1` 拆分 4 份仅 `/home` 使用的全局阻塞 CSS（−58.57 KB raw）

- **涉及文件**：
  - `frontend/src/App.vue`（L59-L67）
  - `frontend/src/app/HomeView.vue`
  - `frontend/src/domains/common/user/components/FloatingAccountPanel.vue`
- **根因**：
  - `App.vue` 全局引入的 4 份样式表打包进了阻塞全路由首屏渲染的 `index-*.css`（66.61 KB raw / 13.73 KB gz）：
    - `user-center-theme.css`（30.35 KB）
    - `ui-panel-theme.css`（11.38 KB）
    - `tool-panel-theme.css`（10.08 KB）
    - `toc-theme.css`（6.76 KB）
  - 静态扫描确认 `/`, `/register`, `/oauth/callback`, `/404`, `/terms`, `/privacy` 无实际选择器依赖。
- **具体实施步骤**：
  1. 在 `App.vue` 仅保留 `theme.css`（20.7 KB）与 `skeleton.css`（6.35 KB）。
  2. 将 `ui-panel-theme.css`、`tool-panel-theme.css`、`toc-theme.css` 迁入 `HomeView.vue`（非 scoped 导入，保持全局样式层叠顺序一致！）。
  3. 将 `user-center-theme.css` 迁入 `FloatingAccountPanel.vue`（配合 `P3.2` 异步加载后仅用户打开账号中心才加载；先全局搜索 `uc-` 前缀类名确认无其他非账号面板组件在 `HomeView` 外使用，若有则放 `HomeView.vue`）。
  4. **警惕 CSS 层叠优先级变化**：验证导入顺序仍为 `theme.css` → `skeleton.css` → `ui-panel-theme` → `tool-panel-theme` → `toc-theme` → `user-center-theme`（且不被组件 scoped 样式误覆盖）。
- **验收标准**：
  - `npm run build` 后 `dist/assets/index-*.css` 体积从 `66.61 KB` 显著下降至约 `~8–15 KB`（或仅含 `theme`+`skeleton`+`App`）；全站各面板视觉样式无错乱。

---

### - [x] `P3.2` 拆解 `HomeView` 静态闭包（目标减 150–250 KB gz）

- **涉及文件**：
  - `frontend/src/app/HomeView.ts`（L20-L21）
  - `frontend/src/app/HomeView.vue`（L4、L67）
  - `frontend/src/domains/ol/components/MapContainer.ts`（L39、L44、L46、L49）
  - `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts`（L17、L20-L26）
  - `frontend/src/domains/ol/composables/useMapContainerActions.ts`（L11）
  - `frontend/src/domains/ol/layer/composables/useLayerCrsRedeclare.ts`（L21-L22）
  - `frontend/src/domains/ol/services/olRemoteServiceAdapter.ts`（L24-L28）
  - `frontend/src/domains/common/layer-tree/actions/layerExportService.ts`（拆分 3 行 `isVectorManagedLayer`）
  - `frontend/src/app/composables/useHomeEngineSwitch.ts`（L37，`MapCommandBus`）
- **根因（已通过 `dist` 闭包验证的 5 条静态重链）**：
  1. `FloatingAccountPanel`、`MagicCursor` 静态挂载于 `HomeView`（默认都不可见）。
  2. `useLayerCrsRedeclare` 静态拉入 `proj4` + `ol/proj/proj4`。
  3. `useMapLayerAndRoutePipeline` 仅为了 3 行 `isVectorManagedLayer` 静态拉入 `layerExportService`（带 `ol/format/WKT` 与 `styledKmlExport`）；`useMapContainerActions` 也静态拉入 `createLayerExporter`。
  4. `MapContainer.ts` 从桶 `@ol/tile-source/index.ts` 导入，且静态导入 `olRemoteServiceAdapter`，拉入 `WMTSCapabilities`、`MVT`、`VectorTileSource`、`TileWMS`。
  5. `useMapLayerAndRoutePipeline` 静态拉入 `useSpatialAnalysis`、`useDistrictManager`、`useRouteRendering` 等异步面板对应管线；`useHomeEngineSwitch` 静态拉入 `MapCommandBus`。
- **具体实施步骤**：
  1. 将 `FloatingAccountPanel` 改为 `defineResilientAsync` 并用 `v-if="hasOpenedAccountPanel || isAccountPanelOpen"` 守卫（首次打开后保持状态不销毁）；`MagicCursor` 改为 `defineAsyncComponent` 并用 `v-if="isMagicMode"` 守卫。
  2. 提取极简无依赖 `isVectorManagedLayer` 至独立小文件（如 `domains/common/layer-tree/utils/vectorLayerGuard.ts`，同步 `frontend-structure.md`），`layerExportService.ts` 原地 re-export 保持兼容；`useMapContainerActions.ts` 改为在导出点击时动态 `import('@common/layer-tree/actions/layerExportService')`。
  3. `useLayerCrsRedeclare.ts` 改为在 `redeclareLayerCrs()` 内部动态 `import()` `crs-engine` 与 `crsUtils`（切断 `proj4` 静态依赖）。
  4. `MapContainer.ts:49` 改为从具体子文件深导入 `buildRequestProxyUrl`，并在真正切到 `custom` 底图 URL 时动态 `import()` `autoTileSource`；在 `olRemoteServiceAdapter.ts` 中对 `WMTSCapabilities`、`VectorTileLayer`/`MVT` 按类型按需动态导入。
  5. 评估并将 `useSpatialAnalysis`、`useDistrictManager`、`useRouteRendering`、`MapCommandBus` 改为按首次调用动态加载（确保保留 Agent 命令与面板直调契约，**注意严禁产生循环依赖**）。
- **回归测试与门禁**：
  - 跑 `CheckDomainDeps.py`、`CheckArchGuardrails.py`（确认 FE SCC=0）、`CheckStructureTree.py`、`vitest` 全量；
  - `npm run build` 后对比 `HomeView` 闭包 gzip 体积前后变化（写入日志）。

---

### - [x] `P3.3` 拆解 `CesiumContainer` 静态闭包（目标减 180–250 KB raw）

- **涉及文件**：
  - `frontend/src/domains/cesium/components/CesiumContainer.ts`（L28-L32）
  - `frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts`（L21-L35）
  - `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`（L25，`GeoTerrainProvider` / `pako`）
- **根因**：
  - `CesiumContainer.ts` 静态导入 `PalaceExplanationPanel` + `FengShuiCompassSvg`（直接拉入 **89.82 KB** `compassAnalysisSession`），而 `MapContainer.ts` 早已经异步化。
  - `CesiumToolPanel`（拉入 `LilGuiControls` + `lil-gui`）静态导入（面板默认关闭）。
  - `useCesiumDataImport.ts` 静态导入全部 7 个 3D 文件加载器（`geojson`/`kml`/`shp`/`gltf`/`czml`/`geotiff`/`tileset` + `proj4` + `crsConfirm` + `rasterColorRamp`）。
  - `useCesiumBootstrap.ts` 仅为 unmount 调 `destroySharedGeoDecodePool()` 静态导入 `GeoTerrainProvider`（拉入 `pako/lib/inflate.js`）。
- **具体实施步骤**：
  1. 将 `FengShuiCompassSvg`、`PalaceExplanationPanel`、`CesiumToolPanel` 改为 `defineAsyncComponent`（配合 `v-if`，面板开启或启用罗盘时挂载）。
  2. 在 `useCesiumDataImport.ts` 中将 7 个 loader 改为按文件扩展名/数据类型动态 `import()`（保留统一导入取消、进度回调、健康登记与错误提示契约）。
  3. 对 `destroySharedGeoDecodePool()` 设轻量模块级注册钩子（`GeoTerrainProvider` 首次真正加载后才注册销毁回调），让 `useCesiumBootstrap.ts` 不再静态依赖 `GeoTerrainProvider` 与 `pako`。
- **验收标准**：
  - `npm run build` 后对比 `CesiumContainer` 闭包大小，确认 `compassAnalysisSession`、`lil-gui`、`pako` 不再出现在 `CesiumContainer` 静态 import 列表中；3D 导入与罗盘/控制台功能单测全绿。

---

### - [x] `P3.4` `index.html` 资源提示、死图清理、`_headers` 强缓存与 `min-enhanced.js` 延后加载

- **涉及文件**：
  - `frontend/index.html`（L19-L26、L263）
  - `frontend/src/app/composables/useRingPatternStyle.ts`（L37）
  - `frontend/public/images/njnu-media/d-bg2_1.png` → WebP
  - 删除 3 张已确认零引用死图（**执行前务必再全局 grep 确认一次零引用！**）：
    - `frontend/public/images/njnu-media/raw.png`（125.31 KB）
    - `frontend/public/images/njnu-media/d-bg2_1-mobile_old.png`（124.05 KB）
    - `frontend/public/images/院徽.webp`（70.66 KB）
  - `frontend/public/_headers`（L1-L4）
  - `frontend/public/min-enhanced.js`（**严格保持 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true`！**）
- **具体实施步骤**：
  1. 移除 `index.html:19-26` 对 `d-bg2_1.png` 的全局 `fetchpriority="high"` preload（避免 `/#/home` 抢带宽与控制台未使用警告）。
  2. 将 `d-bg2_1.png`（62.75 KB PNG）转换为高质量透明 WebP（目标 ~15–25 KB），更新 `useRingPatternStyle.ts` 指向新 `.webp` 文件并删除旧 PNG（或核验无其他引用后删）。
  3. 在 `index.html` `<head>` 添加关键源资源提示：
     - `<link rel="preconnect" href="https://api.negiao.cn" crossorigin />`
     - `<link rel="dns-prefetch" href="https://negiao-webgis.hf.space" />`
     - `<link rel="dns-prefetch" href="https://vpn.negiao.cn" />`
     （注：确认 `CheckConfigRegistry.py` 是否检查 `index.html` 中的域名；若门禁拦截则按 `CheckConfigRegistry` 规则调整为 `vite.config` 注入或合规注释。）
  4. 全局 `grep` 确认 `raw.png`、`d-bg2_1-mobile_old.png`、`院徽.webp` 在全仓零引用后删除（**绝对禁止触碰 `frontend/public/demo/*`**）。
  5. 为 `frontend/public/_headers` 补充缓存策略（保留既有安全头）：
     - `/assets/*`: `Cache-Control: public, max-age=31536000, immutable`
     - `/cesium/*`: `Cache-Control: public, max-age=2592000`
     - `/images/*`: `Cache-Control: public, max-age=604800, stale-while-revalidate=86400`
  6. 将 `index.html:263` 的 `src="/min-enhanced.js"` 改为 `src="./min-enhanced.js"`（兼容子路径部署）。
  7. 在 `frontend/public/min-enhanced.js` 中，将两段 SDK `<script>` 的动态注入包裹到 `window.addEventListener('load', ...)` + `requestIdleCallback`（降级 `setTimeout(..., 1500)`）中执行；**一字不改 `LA.init` 的 `screenRecord: true` / `hashMode: true` 和 `LingQue.Monitor` 的 `sendSpaPv: true`**。
- **验收标准**：
  - `CheckConfigRegistry.py`、`CheckStructureTree.py` 通过；`index.html` 不再有全局无用 preload；`min-enhanced.js` diff 确认三项开关仍全为 `true`。

---

### - [x] `P3.5` 精简同步 `locales/core` 并优化 `/register` 初始加载

- **涉及文件**：
  - `frontend/src/locales/core/zh-CN.ts`（L32-L112）
  - `frontend/src/locales/core/en-US.ts`（L32-L112）
  - `frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`
  - `frontend/src/app/RegisterView.ts`（L51、L440）
  - `frontend/src/domains/common/ui/TurnstileWidget.ts`（L3，以实际路径为准先 grep 定位）
- **具体实施步骤**：
  1. 将 `locales/core/{zh-CN,en-US}.ts` 中约 110 行仅文件导入才用到的 `importCrs*` / `importLarge*` 文案迁入异步全量语言包（`locales/{zh-CN,en-US}/misc.ts`），减小入口 `index-*.js` 体积；确保文件导入前全量语言包已加载（或提供兜底）。
  2. 在 `RegisterView.ts:51` 中将 `apiLocationTrackVisit` 改为按需动态导入；在 `TurnstileWidget` 中将 `apiGetPublicConfig` 改为原生 `fetch`（复用 `publicRuntime.ts`）或惰性导入，让 `/register` 首屏不急切解析 `client-*.js`（`axios`）。
  3. 升级 `RegisterView.ts:440` 的 `launchDeferredGisWarmup`：在用户聚焦输入框开始登录时顺带预热 `loadHomeView()` 分片（不仅预热 `mapRuntimeDeps.ts`）。
- **回归测试**：
  - 跑 i18n 相关测试（核查 key 完整性：中英文 1:1 对齐）、`RegisterView` 与 `Turnstile` 相关单测。
- **验收标准**：
  - `index-*.js` 闭包下降；`/register` 初始静态闭包不再包含 `client-*.js`（若所有依赖已解耦，以构建实测报告为准）。

---

## 本阶段验证命令（Windows PowerShell 5.1）

```powershell
cd frontend
npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx eslint src --max-warnings=0; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx vitest run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cd ..

# 只读检查（严禁 --update）
python Scripts/CheckBundleBudget.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckStructureTree.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDocumentation.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckConfigRegistry.py -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDomainDeps.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckVueParadigm.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckUiConventions.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckArchGuardrails.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 需人工 / 真机复核项

- [ ] `/`, `/register`, `/#/home` 三个路由各面板与账号中心样式无错位、无闪白
- [ ] 子路径与根路径部署下 `./min-enhanced.js` 正常在 `load` 空闲后上报，`screenRecord` / `sendSpaPv` 保持开启
- [ ] 3D 导入各格式（GeoJSON/KML/SHP/GLB/CZML/GeoTIFF/3D Tiles）及罗盘、导出功能正常
- [ ] 若 CI 需更新 `bundle-budget-baseline.json`，记录实测缩减量并提示用户由 CI workflow 收紧
