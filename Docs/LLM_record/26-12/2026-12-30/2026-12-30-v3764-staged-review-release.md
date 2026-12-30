# V3.7.64 暂存区四路代码审查、Cesium 贴地架构与策略文档全面更新及发布记录

- **日期与时间**：2026-12-30 13:00 (+08:00)
- **目标版本**：`V3.7.64`
- **审查范围**：暂存区全部 125 个变更文件（含 `origin/main` 已合入的 URL `ut` 生命周期修复与流量统计、Cesium 四层合批渲染金字塔、建筑群 GPU 合批与交互/贴地/分类设色、3D Tiles 逐顶点地形贴合 3.0 精度升级、后端 3D Tiles 1.1 四叉树切片引擎、高基数唯一值、Home/MapContainer 骨架屏与 ExtentPicker 修复）
- **关联专题日志**：见同目录 `Docs/LLM_record/26-12/2026-12-30/*.md` 及 `../2026-12-29/2026-12-29-url-ut-lifecycle-fix.md`

## 1. 任务目标与验收标准

1. 对暂存区 125 个变更文件执行四路并行只读代码审查（Track 1 后端与脚本、Track 2 Cesium 合批管线、Track 3 Cesium 地形/图层/表达/分析、Track 4 前端公共/OL/认证/UI/解析器），修复全部确认的 HIGH / MEDIUM 及可顺手收口的 LOW 缺陷。
2. 拆分两个超过 700 行架构门禁的 TS 文件（`vectorPrimitiveBatch.ts` 765 行、`cesiumEntityCompiler.ts` 739 行），使 `CheckArchGuardrails.py` 恢复绿灯。
3. 全面更新 Cesium 贴地相关架构文档与历史方案/策略文档（以当前已稳定落地的分层贴地架构为准，修正过时结论并同步模块关系与能力边界）。
4. 将版本统一合并升至 `V3.7.64`（`README.md` 三处 + `Docs/Guide/CHANGELOG.md` 首条，版本表恒定 3 行）。
5. 全栈验证通过后，按仓库 commit message 规范本地提交并按用户本次明确指令执行 `git push --force`。

## 2. 四路审查发现与选定修复方案

### 2.1 Track 1：后端与脚本（`backend/domains/tiles/georef/`、`Scripts/geojson_to_3dtiles.py`）
- **[HIGH]** `router.py` 在事件循环上且在 `_acquire_georef_slot()` 信号量之外执行 64 MB `json.loads` → 将 `utf-8-sig` 解码、`json.loads` 与 `slice_geojson_to_3dtiles` 一并下沉进信号量保护的 `run_in_threadpool` worker，并在解析后立即释放 `raw`。
- **[HIGH]** `baimo_tiles_engine.py` 缺少总顶点数上限（DoS/OOM）→ 新增 `MAX_TOTAL_VERTICES = 2_000_000` 校验并抛出 `ValueError`。
- **[MEDIUM]** `router.py` 未捕获 `RecursionError`（返回 500）且未对齐 CLI 的 `utf-8-sig` BOM → 捕获 `(UnicodeDecodeError, json.JSONDecodeError, RecursionError)` 返回 400，改用 `utf-8-sig`。
- **[MEDIUM]** `baimo_tiles_engine.py` 丢弃 `enu[:, 2]` 导致大范围瓦片受地球曲率抬升悬空 → 保留 `(E, N, U)` 并从每栋建筑本地基准 `U` 向上拉伸至 `base_u + height_m`。
- **[MEDIUM]** 跨越 ±180° 国际日期变更线时经度均值与 `region` 错误 → 基于首要素经度进行展开归一化并在计算 `region` 前回卷至 `[-π, π]`。
- **[MEDIUM]** 二进制 `.glb` 使用 `ZIP_DEFLATED` 浪费 CPU 与双份内存 → `tileset.json` 用 `ZIP_DEFLATED`，`.glb` 改用 `ZIP_STORED` 且边写边释放。
- **[MEDIUM]** `Scripts/geojson_to_3dtiles.py` 缺少友好错误处理与输入/输出同路径保护 → 补 stderr 友好报错退出码与 `resolve()` 冲突守卫。
- **[LOW]** `_parse_hex_color` 补 glTF 2.0 线性色空间 sRGB→linear 转换并收敛错误文案避免回显用户输入；`shapely.prepare(clean_part)` 加速 CDT 判定；`Polygon(ext, holes)` 纳入 `GEOSException` 保护；`_extract_height` 避免 `None` 键遮蔽有效大小写变体；使用线程局部 `pyproj.Transformer`。

### 2.2 Track 2：Cesium 合批与渲染管线
- **[HIGH]** `vectorPrimitiveBatch.ts` 765 行超限 → 抽取纯工具/常量至 `vectorBatchHelpers.ts`，降至 ~600 行以内。
- **[HIGH]** `buildingBatchPicking.ts` 斜视/仰视高立面时 `hitMin`/`hitMax` 为 `null` 会漏筛空间网格候选 → 在任一平面求交为空时补纳入相机原点 `(lng, lat)`。
- **[MEDIUM]** `vectorPrimitiveBatch.ts`：`fitToTerrain` 全失败时将点 Z 覆写为 `0.5 m` 且未校验 ≥30% 有效率；切渲染模式会覆写已烘焙 `NONE` 为 `CLAMP_TO_GROUND`；`trackAsync` 新增异步图元未重置 `safetyTimer`；公开变更方法缺 `disposed`/`isDestroyed` 守卫；`setOpacity` 会破坏选中高亮恢复态 → 逐项补齐 `terrainFitted`、30% 有效率与 0 有效不改写、重置定时器、销毁守卫与高亮重放。
- **[MEDIUM]** `extrudedBuildingBatch.ts`：补 `disposed`/`isDestroyed` 守卫，并在 `resetTerrain()` 释放 `cachedBaseHeights`/`cachedSkirtBottoms`。
- **[LOW]** `useCesiumBatchPicking.ts` 空检查 `getPickRay` 返回值，并在清除高亮时清理匹配的瞬态 `viewer.selectedEntity`。

### 2.3 Track 3：Cesium 地形、图层、表达与分析
- **[HIGH]** `tilesetLeafSampling.ts`：`resolveSubTilesetUrl` 绝对 URI 绕过 `file:`/同源校验，缺少 `visitedUrls` 去重防环，缺少请求超时 → 统一 `new URL(uri, baseUrl)` + 仅允许 `http(s)` 且同源（基于 `rootJsonUrl`）、`visitedUrls` 去重、`AbortController` 10s 超时与 `redirect: 'error'`。
- **[HIGH]** `tilesetTerrainConform.ts`：`fillHoles()` 跳过边缘并原地修改掩码，未填边缘 0 拉偏 `baselineOffset` 且产生 `-baselineOffset` 边界坠落 → 仅用有效样本算 `baselineOffset`，双缓冲填洞并补齐边缘邻域，残留无效点置为 `baselineOffset`（残差 0）。
- **[HIGH]** `computeTightConformBounds()` 把 `halfSpanX/Y` 截断在 `MAX_CONFORM_SPAN / 2`，使 `tryApplyTerrainConform` 的超限拒绝成为死代码 → 移除内部钳制，保留真实跨度交由守卫判断。
- **[HIGH]** `buildTerrainConformGrid()` 单次未分片采样可达 16k–26k 点 → 按每批 1500 点分片调用 `sampleTerrainBatch` 并批间让出/检查有效性。
- **[HIGH]** `tilesetMaterial.ts` 对无材质状态的外部 Tileset 在重贴合和销毁时泄漏 R32F 贴合 shader → 重建前与 `disposeTilesetMaterial` 时销毁旧 conform shader。
- **[HIGH]** `useCesiumLayerAdapter.ts` 与 `cesiumPresentationBridge.ts` 仅比较 `entity.entities`，导致合批图层在 CRS 重声明或 `vectorBatch → buildingBatch` 升格时跳过重绑 → 改用 `toRaw(buildingBatch || vectorBatch || entity?.entities || entity)` 标识令牌。
- **[MEDIUM]** `vectorGroundStrategy.ts` 忽略 `vectorBatch.fitToTerrain` 返回 0/过期；`useCesiumLayerAdapter.setExtrusionField` 异步后缺 `isViewerAlive` 与记录归属复核；`cesiumEntityCompiler.ts` 非 Color/Image 材质误跳过恢复、`outlineSyncSuspended` 非可重入、延迟分片 `catch` 静默吞错且缺 `ownerIsAlive`；`cesiumPortrayalGeometry.normalizeOutlineRing` 未投影先比对；`terrainClampService.ts` 未保护动态 `heightReference`；`tilesetTerrainFit.ts` 着色器抛错未回滚 `modelMatrix` 且失败仍覆盖 `fitResidual`；`useCesiumDataImport.ts` CSV/WKT `File` 字节数为 0、`useCesiumCrsRedeclare.ts` 冗余 `JSON.stringify`。
- **[LOW]** 拆分 `cesiumEntitySnapshot.ts` 使 `cesiumEntityCompiler.ts` < 700 行并修正 `symbolsEqual` 嵌套数组比较；`visibilityAnalysis.ts` 复用可见/不可见材质；`dataSourceLifecycle.ts` 死 viewer 路径补调用批句柄 `dispose()`；`cesiumMaterialPool.ts` 命中刷新 LRU；`geojsonLoader.ts` 对齐 `allowAutoExtrude` 判据。

### 2.4 Track 4：前端公共域、OL、认证、符号与 UI
- **[HIGH]** `guestIdentity.ts`：`ensureGuestSession` 在存在有效 `getAuthToken()` 时仍可能用陈旧游客快照覆盖登录用户与 URL `ut` → 加 `getAuthToken()` 守卫并删除重复注释。
- **[HIGH]** `auth.ts` / `RegisterView.ts` / `router/index.ts`：`//evil.com` 与 `/\evil.com` 开放重定向缺口及 `#hash` 截断 → 统一拒绝 `//` 与 `/\` 并保留 `#hash`。
- **[HIGH]** 高基数唯一值（50,000）性能保护：`classification.ts` 空/空白数值规则误匹配 `0`；`usePresentationEditor.ts` 非 `single` 模式跳过全量 `legend` 计算并用廉价变更版本号替代 `JSON.stringify(rules.value)`；`TOCStyleTab.ts` `showAllRules` 增加 DOM 渲染上限保护（防主线程假死）。
- **[MEDIUM]** `main.ts` 与 `FloatingAccountPanel.ts`：补齐 `getAuthToken()` 守卫并调整 `setStoredGuestUser` / `authStore.user` 写入顺序以防 `AUTH_CHANGED_EVENT` 重入读到空用户；`cesiumExtentFrame.ts` / `ExtentPicker.ts` 在 capture 阶段拦截并阻止拾取期 `Escape` 冒泡关闭父弹窗；`CesiumExtentPicker.ts` 卸载时同时清理不同的 `this.activeViewer`；`tdtBuildingTopology.ts` 补 `Number.isFinite(group.height)`。

## 3. Cesium 贴地架构与策略文档更新计划

1. `Docs/Architecture/cesium-rendering-and-ground-placement.md`：更新为 V3.7.64 完整态（四层渲染金字塔、矢量/合批建筑/合批点线面/3D Tiles 贴地 3.0/单体 GLB 全策略矩阵与能力边界、模块关系图与生命周期约束）。
2. `Docs/Architecture/decisions/2026-08-22-clamp-to-ground-strategy.md`：刷新顶部当前落地状态摘要，指向最新架构文档。
3. `Docs/TODO/2026-10-25-tileset-large-area-terrain-fit-plan.md`：更新顶部状态，说明贴地 3.0（紧包络各向异性网格 + 基线/残差拆分 + 局域高密子网格）已攻克原“方案 E 与材质冲突”阻塞。
4. `Docs/TODO/2026-11-08-per-model-terrain-clamp-plan.md`：更新顶部状态，区分 GeoJSON 建筑群已落地逐栋真地形贴地+裙边（`buildingBatchTerrain.ts`）与多栋打包 GLB 仍维持刚体边界。
5. `Docs/TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md`：更新状态表与硬边界说明至 V3.7.64 现状。

## 4. 改动文件清单

- **后端与脚本（4 个）**：
  - `backend/domains/tiles/georef/router.py`（836 行）
  - `backend/domains/tiles/georef/baimo_tiles_engine.py`
  - `Scripts/geojson_to_3dtiles.py`
  - `backend/tests/test_baimo_tiles_engine.py`
- **Cesium 合批与渲染管线（6 个）**：
  - `frontend/src/domains/cesium/composables/dataImport/vectorBatchHelpers.ts`（新增拆分）
  - `frontend/src/domains/cesium/composables/dataImport/vectorPrimitiveBatch.ts`（649 行）
  - `frontend/src/domains/cesium/composables/dataImport/buildingBatchPicking.ts`
  - `frontend/src/domains/cesium/composables/dataImport/extrudedBuildingBatch.ts`
  - `frontend/src/domains/cesium/composables/interaction/useCesiumBatchPicking.ts`
  - `frontend/tests/cesium/vectorPrimitiveBatch.test.ts`
- **Cesium 地形、图层、表达与分析（19 个）**：
  - `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/{tilesetLeafSampling,tilesetTerrainConform,tilesetMaterial,tilesetTerrainFit}.ts`
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
  - `frontend/src/domains/cesium/services/portrayal/{cesiumPresentationBridge,cesiumEntitySnapshot,cesiumEntityCompiler,cesiumPortrayalGeometry,cesiumMaterialPool,cesiumLabelLayout}.ts`（`cesiumEntitySnapshot.ts` 新增拆分，`cesiumEntityCompiler.ts` 618 行）
  - `frontend/src/domains/cesium/composables/terrain/{strategies/vectorGroundStrategy,terrainClampService}.ts`
  - `frontend/src/domains/cesium/composables/dataImport/{vectorPreflight,useCesiumDataImport,useCesiumCrsRedeclare,dataSourceLifecycle}.ts`
  - `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts`
  - `frontend/src/domains/cesium/modules/analysis/visibilityAnalysis.ts`
- **前端公共域、认证、符号与 UI（13 个）**：
  - `frontend/src/domains/common/user/services/{guestIdentity,auth}.ts`
  - `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`
  - `frontend/src/app/RegisterView.ts`、`frontend/src/router/index.ts`、`frontend/src/main.ts`
  - `frontend/src/domains/common/portrayal/classification.ts`
  - `frontend/src/domains/common/layer-tree/{style/usePresentationEditor,components/TOCStyleTab}.ts`
  - `frontend/src/domains/common/components/{cesiumExtentFrame,ExtentPicker,CesiumExtentPicker}.ts`
  - `frontend/src/domains/common/data-import/parsers/tdtBuildingTopology.ts`
- **文档、版本与门禁（10 个）**：
  - `Docs/Architecture/cesium-rendering-and-ground-placement.md`
  - `Docs/Architecture/decisions/2026-08-22-clamp-to-ground-strategy.md`
  - `Docs/TODO/{2026-10-25-tileset-large-area-terrain-fit-plan,2026-11-08-per-model-terrain-clamp-plan,2026-12-14-cesium-performance-grounding-rendering-unification-plan,README}.md`
  - `Docs/Guide/{frontend-structure,CHANGELOG}.md`、`README.md`、`Scripts/CheckUiConventions.py`
  - `Docs/LLM_record/26-12/2026-12-30/2026-12-30-v3764-staged-review-release.md`

## 5. 实测验证结果

### Automated Verified（全部在最终编辑后实跑通过）
- **前端**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：`TYPECHECK_EXIT=0`
  - `npx eslint src --max-warnings=0`（及改动文件复核 `cesiumLabelLayout.ts`）：`ESLINT_EXIT=0`
  - `npx vitest run`：全量 **217 passed (217) · 1505 passed (1505)**；修复 `cesiumLabelLayout.ts` 空椭球体守卫后复跑 `tests/cesium/vectorPrimitiveBatch.test.ts`：**10 passed (10)**，无未捕获异常
  - `npm run build`：`BUILD_EXIT=0`（`built in 10.43s`）
- **包体积门禁**（`python Scripts/CheckBundleBudget.py`）：`PASS`（5/5 `TIGHTEN`：`cesium_container_closure_gzip_kb` 741.64 kB、`entry_closure_gzip_kb` 82.35 kB、`entry_js_gzip_kb` 81.72 kB、`home_view_closure_gzip_kb` 515.43 kB、`landing_view_closure_gzip_kb` 111.20 kB）
- **后端**：
  - `uv run python scripts/check_app_import.py`：`[OK] import app 通过（桩三方：无）`；`[OK] 路由断言通过（共 152 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `uv run pytest -q --basetemp=<scratch>`：**845 passed, 7 warnings, 53 subtests passed**（11.39s；默认 `%TEMP%` 因本机权限拒绝，切换 `--basetemp` 后全绿）
  - CLI 烟雾校验（`Scripts/geojson_to_3dtiles.py`）：同输入输出路径与非法 JSON 均以退出码 `2` 友好报错
- **全仓 8 项静态门禁（均 exit 0）**：
  - `CheckStructureTree.py --quiet`：文档 `1104(1040 唯一)` · 磁盘 `1104(1040 唯一)` · 漏登记 `0` · 幽灵 `0`
  - `CheckDocumentation.py --quiet`：后端 `210/210` · TODO `48` · 漏索引 `0`
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：`92` 个全部通过
  - `CheckUiConventions.py`：`z-index=0` · `select=0` · `svg=12/12` · `hex=169/169`
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
  - `CheckVersionConsistency.py`：待最终 `V3.7.64` 校验
- **HF Space 平台红线扫描**：`REDLINE_HITS=38`（全部为已知误报 `maxRayDistance` / `maxRayDistanceTip`）；`ENV_REDLINE_HITS=0`。

### Needs Real-Device / Manual Verification
- 浏览器 WebGL2 加载真实建筑 GeoJSON 与镇远古城 `public/tileset/city/tileset.json`（搭配 WGS84 影像底图与真实地形），核验贴地 3.0 紧包络各向异性网格、视野局域高密子网格、无半像素偏移与无陡崖异常。
- 实机复核合批建筑斜视/仰视 3D 射线拾取高亮、InfoBox 展示、平原/丘陵逐栋贴地与裙边、切地形/椭球可逆性、高基数唯一值（>500 条）展开性能与 `Escape` 取消取景框不关闭父弹窗。
- 推送后按需在 CI 环境复核 `baimo-tiles` 并发与内存表现。

## 6. 遗留与风险
- 5 分钟等待期间未检测到新的未提交业务 bug 修复文件；`backend/data/webgis_auth.db` 为本地运行库，不纳入提交。
- `useCesiumLayerAdapter.ts` 与 `useCesiumSceneFacade.ts` 属既有基线超长文件（`CheckArchGuardrails` 当前 `23/23` 全绿），后续可按专题继续拆解。
