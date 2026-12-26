# 暂存区代码审查与 V3.7.57 版本整合

- **日期**：2026-12-26
- **状态**：已完成

## 任务目标与验收标准

- 对当前暂存区（44 个文件 / +1965 −232）做完整 diff 审查，只报告本次变更引入、当前可触发、证据闭合的缺陷。
- 将本批次整合为 **V3.7.57**：同步根 `README.md` 三处（简介行 / 版本演进表首行且恒定 3 行 / 页脚）与 `Docs/Guide/CHANGELOG.md` 顶部条目，`CheckVersionConsistency.py` 必须通过。
- 修复因本次改动断裂的连带问题（测试契约、文档漂移），使仓库验证套件恢复全绿；**不执行任何 Git 写操作**（不 commit / 不 push / 不改动暂存区）。

## 现状 / 根因与影响模块分析

审查覆盖 `.github/workflows/deploy.yml`、后端 `georef_engine.py` / `router.py` / `upstream_errors.py`（新增）/ `vectorize_engine.py` / `vectorize_seamless.py`（新增）与两份后端测试，前端 `api/georef.ts`、`useGeoref*.ts`、`yieldUi.ts`、`GlobalLoading.{ts,vue}`、`useManagedLayerStyle.ts`、`RoutePlannerPanel.ts`、落地页三件套与四份前端测试，以及 README / Docs / 结构树 / 包体积基线。

确认缺陷：

1. **[P2] 后端探测测试契约断裂（本次改动引入）** — `georef_engine._probe_zoom_valid()` 现在恒定以关键字 `stats=step_stats` 调用 `_fetch_tile_bytes()`；`tests/test_georef_pillow_hardening.py::test_probe_zoom_valid_rejects_tiff_and_oversized_png_but_allows_gif` 与 `tests/test_fullstack_audit_20261224.py::test_georef_probe_zoom_valid_rejects_transparent_tiles` 的 `fake_fetch(client, url, semaphore, retries, timeout, _b=tile_bytes)` 没有 `stats` 形参，直接 `TypeError: got an unexpected keyword argument 'stats'`。实测 `uv run pytest -q` = **2 failed, 775 passed**，仓库后端门禁全红（生产运行时不受影响，真实 `_fetch_tile_bytes` 已支持 `stats`）。
2. **[P3] 导出下载阶段全失败时丢失上游状态（本次改动引入）** — `export_png()` 在 `downloaded_tiles <= 0` 分支调用 `_classify_upstream_failure(tile_url_template, {}, 0)`，丢弃 `build_geotiff_from_tiles()` 结果里的 `http_error_counts` / `network_errors`；探测通过后整批瓦片被 429 限流或上游 5xx 打满时，会被误判为 `GEOREF_NO_IMAGERY`（HTTP 422「请更换范围或切换底图」），而不是 `GEOREF_UPSTREAM_BLOCKED`（429）/ `GEOREF_UPSTREAM_ERROR`（502）。属错误归类与误导性引导，不丢数据。
3. **文档漂移** — `Docs/LLM_record/26-12/2026-12-26/2026-12-26-ol-selected-feature-zindex.md` 的「涉及文件」登记了并不存在的 `frontend/tests/ol/managedFeatureHighlightZIndex.test.ts`（新增），实际用例落在既有 `frontend/tests/portrayal/olPresentation.test.ts`。

已核查并排除（不作为缺陷报告）：`TileFetchStats` / `TileDownloadUpstreamError` 字段与 `_fetch_tile_bytes(stats=...)` 签名一致；路由 `except GeorefTileUpstreamError` 位于 `except RuntimeError` 之前且 `export_png` 在同一 try 内；`withImportMask` 六个调用点全部改为 `(signal) => …` 且各 `catch` 均静默处理取消（`useGeorefVectorize` 依赖既有 `controller.signal.aborted` 判定）；`backendAPI` 拦截器对 502/504/422/429 均回填 `detailCode` + `originalError`，`silent: true` 生效且不会双弹 toast；`useManagedLayerStyle` 的 `compiled` 在四个分支均为新建/克隆 Style（`withoutText` 走 `clone()`），置顶 `zIndex` 不会污染共享样式；OL 域既有样式级 `zIndex` 最高 40，9000/10000 不会与图层带冲突；落地页与 README 全部 `ui=` 短码实测解码为预期叶节点（`1.Uxg→side.toolbox.layers`、`1.iIDD→side.toolbox.analysis`、`1.tZKWbQ70→cesium.console.modules`、`1.CUu→side.route`、`1.1→side.chat`、`1.CPDfN→account.overview`、`1.C0II→side.toolbox.measure`、`1.PQ→side.buildings`、`1.xG→side.georef`、`1.U7→side.compass`、`1.unSZJBZn1→modules+cloud`、`1.gzBN9gCnh→modules+fluid`）；`deploy.yml` 仅两处 LFS 清单且均已补 `*.zip`；无缝分区在 1024²–4096²（32px/16px 斑块）实测 1.1s/33MB → 17.5s/529MB（Python 追踪内存），典型 AI 输出规模可接受，不构成容量缺陷。

## 方案对比与选定方案

- 测试契约断裂：**改测试**（为两处 `fake_fetch` 补 `stats=None` 形参）而非改生产调用——生产侧 `_fetch_tile_bytes(stats=…)` 是既有契约，`_probe_zoom_valid` 透传统计正是本次功能所需。
- P3 错误归类：仅报告并给出最小补丁，不在本次擅自改动错误语义（属产品文案/状态码取舍，留给用户确认）。
- 文档漂移：直接订正「涉及文件」为实际文件。
- 版本整合：README 三处 + CHANGELOG 顶部条目，版本表删最旧行保持恒定 3 行。

## 改动文件清单

- `backend/tests/test_georef_pillow_hardening.py`（`fake_fetch` 补 `stats=None`）
- `backend/tests/test_fullstack_audit_20261224.py`（`fake_fetch` 补 `stats=None`）
- `Docs/LLM_record/26-12/2026-12-26/2026-12-26-ol-selected-feature-zindex.md`（涉及文件订正）
- `README.md`（简介行 / 版本演进表 / 页脚 → V3.7.57）
- `Docs/Guide/CHANGELOG.md`（新增 V3.7.57 条目）
- 本日志（新增）

## 实测验证结果

### Automated Verified

- `cd backend && uv run pytest -q`：`777 passed, 32 subtests passed`（修复前 `2 failed, 775 passed`）
- `cd frontend && npm run typecheck`：通过（0 errors）
- `npx eslint src --max-warnings=0`：通过（0 warnings / 0 errors）
- `npx vitest run`：`183 files / 1246 tests passed`
- `python Scripts/CheckStructureTree.py --quiet`：漏登记 0 · 幽灵条目 0 · 同名计数漂移 0
- `python Scripts/CheckDocumentation.py --quiet`：后端结构树 205/205 · TODO 顶层方案 46 漏索引 0
- `python Scripts/CheckConfigRegistry.py -q`：全部通过
- `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL 0
- `python Scripts/CheckVueParadigm.py frontend/src`：90/90 全部通过
- `python Scripts/CheckUiConventions.py`：通过
- `python Scripts/CheckVersionConsistency.py`：`OK V3.7.57 · README 三处 + CHANGELOG 一致，版本表 3 行`
- `python Scripts/CheckArchGuardrails.py --quiet`：FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=22/23 · PY>850=2/2
- 面板短码实测解码（`decodePanelState` 等价实现）：`1.Uxg→side.toolbox.layers`、`1.iIDD→side.toolbox.analysis`、`1.tZKWbQ70→cesium.console.modules`、`1.CUu→side.route`、`1.1→side.chat`、`1.CPDfN→account.overview`、`1.C0II→side.toolbox.measure`、`1.PQ→side.buildings`、`1.xG→side.georef`、`1.U7→side.compass`、`1.unSZJBZn1→modules+cloud`、`1.gzBN9gCnh→modules+fluid`
- 无缝分区规模探针（6 类分块随机场，`smooth_contour=True, simplify_px=0.8`）：1024²/32px `1.1s·33MB`、2048²/32px `4.2s·132MB`、2048²/16px `12.9s·278MB`、4096²/32px `17.5s·529MB`（Python 追踪内存峰值）

### Needs Real-Device / Manual Verification

- 导出上游错误分类：HF Space 后端选「天地图影像 z18」导出 → 立即 `502` + `code=GEOREF_TIANDITU_BACKEND_BLOCKED`，前端仅一条 toast；非天地图空瓦片 → `422` + `GEOREF_NO_IMAGERY`；非天地图超时 → `504` + `GEOREF_UPSTREAM_UNREACHABLE`。
- z19 前期拦截：天地图框选小范围触发 `z19` → 徽章高亮 + 拦截卡片 + 导出按钮禁用；点「切换为 Google 影像」后解除；放大范围或降档位使 `z<=18` 后自动解除。
- 无缝分区：用 6 类 AI 土地利用分类图执行第 4 步矢量化（确认高级设置「无缝全图分区」已勾选），放大到 `1:1,318` 检查黄/红、绿/红、蓝/绿、紫/黄及橙色斑块边界无白缝；单类提取预设应保持关闭。
- 统一取消按钮：导出瓦片包 / 坐标回注 / 本地 GeoTIFF 提取 / 矢量化 / 路线规划遮罩底部均出现同一取消按钮，点击或按 `Escape` 后遮罩立即消失、底层请求中止且不弹错误 toast；系统启动与引擎切换遮罩不出现取消按钮。
- OL 选中置顶：点击与紫色道路、棕色裸土紧邻的 `building_043`，整圈白色高亮边框完全置顶；取消选中后恢复原叠序。
- 落地页直达：13 张特色卡片的「直达面板体验」按钮跳转 `#/home?...` 并展开对应面板（`1.Uxg` 图层管理、`1.PQ` 建筑抓取、`1.CUu` 路线规划、`1.xG` 地理重建等），Cesium 卡片使用相机高度 `z=4000.00`。
- 包体积门禁：需在 `frontend/node_modules` 与 `package.json` 同步后重跑 `npm run build` + `python Scripts/CheckBundleBudget.py` 复核（见「遗留与风险」）。

## 遗留与风险

- 包体积棘轮门禁 `Scripts/CheckBundleBudget.py` 本机**无法定论**：本地 `frontend/node_modules` 与 `package.json` 不同步（`axios@1.20.0 invalid: "^1.22.0"`），实测 entry/closure/home_view 较暂存基线高 `+0.05~0.07 kB`（landing `−0.01 kB`、cesium 持平），无法区分「暂存基线未覆盖整批改动」与「本地依赖陈旧」；未执行 `npm ci` 以免破坏本地环境，需在依赖同步后重跑 `npm run build` + `CheckBundleBudget.py` 复核。
- `backend/uv.lock` 被本次验证用的 `uv run` 连带重写（本地 uv 配置了阿里云 PyPI 镜像，`pypi.org/simple` → `mirrors.aliyun.com/pypi/simple/`，854 行），**不属于本次版本内容**；已用 `git restore --worktree --source=HEAD -- backend/uv.lock` 把工作区恢复为 HEAD 内容，索引中仍是被外部暂存的镜像版，需 `git restore --staged backend/uv.lock` 后再提交。
- 审查过程中暂存区被外部进程整体 `git add`（含本轮全部工作区改动），本轮未执行任何 Git 写操作（不 commit / 不 push / 不 add）。
