# V3.7.45 暂存区 Code Review、缺陷修复与版本归并

- **日期与时间**：2026-12-23 11:30（Asia/Shanghai）
- **基线 HEAD**：`7aab00576`（V3.7.44）
- **目标版本**：`V3.7.45`（整合当前暂存区全部 82 个文件改动为唯一正式版本；**不执行任何 Git 写操作**）

---

## 一、任务目标与验收标准

1. 对暂存区全部 82 个文件改动执行只读 Code Review（遵守 `Docs/Force_command.md` 与 HF Space 平台红线，零 Git 写操作，不修改暂存区状态）。
2. 修复审查发现的真实潜在缺陷与文档/路径/注释漂移。
3. 将版本号统一归并至 **V3.7.45**（同步根 `README.md` 三处、`Docs/Guide/CHANGELOG.md` 顶部条目、`Docs/Guide/project-structure.md` 日志索引及过期的 `basemapPresets.ts` 架构文档引用）。
4. 全部受影响的门禁脚本、前端类型检查/ESLint/Vitest/构建、后端 pytest 通过（或准确区分自动化与待人工验证项）。
5. 输出符合指定格式的 `V3.7.45` commit message。

---

## 二、暂存区变更盘点与基线状态

暂存区共 82 个文件（`+11741 / -2104`），涵盖 6 条主要改动线：
1. **底图下载非 200 错误识别与配额退还**（`backend/domains/tiles/download/{tile_engine,download}.py`、`frontend/src/domains/ol/components/MyDownloadTasks.vue`、`backend/tests/test_download_non200_error.py`）。
2. **全链路性能优化（fast-anything）**：后端 `spatial/{utils.py,operations/aggregation.py,operations/fishnet.py}`、`core/crs_service.py` LRU 缓存；前端 `planar-route/utils/wayLine/path.ts` 可见图缓存、`common/attribute/metadata/valueUtils.ts`、`common/data-import/parsers/amap/clip.ts`、`common/portrayal/resolve.ts`、`common/basemap/basemapPresets.ts` 迁入 `definitions/`（含 1 处 `custom_China_Blender_preset_2` 注记切 `Omap_label`）；新增等价回归测试 `test_spatial_performance_parity.py` 与 `planarRouteParity.test.ts`。
3. **仓库审计修复与构建/统计口径调整**：`backend/api/auth/db.py` 存活探测改查 `sqlite_master`（适配 SQLite 3.45+）、`backend/pyproject.toml` 拆分 `dev` 依赖组 + `deploy/Dockerfile` 加 `--no-dev`、`frontend/public/min-enhanced.js` 保持 `hashMode: true`（同步测试断言）、`.github/traffic.json` 更新至 2026-12-19。
4. **落地页 MOTE 3D 星球沙盒入口**：新增 `frontend/public/play/mote/index.html`（4845 行纯静态本地沙盒）及 `LandingView.{ts,vue}` / `core/{zh-CN,en-US}.ts` 入口。
5. **AI 对话全栈优化、多会话抽屉与 ReadTimeout/UI 恢复**：`backend/api/agent_chat/{db,routes,schemas,upstream}.py` + `backend/app.py`（长连接池、端点探测缓存、模型列表缓存与 `refresh`、`system_config` 代际缓存、`_iter_upstream_chat_events` 单趟结构化流、`ReadTimeout` 不触发整轮重试、`: connected` 首帧刷新、`message` 8000 / `history` 30 放宽）；前端 `api/backend/agent.ts`、`useChatSession.ts`、`Chat{ConfigPanel,InputBar,MessageList,PanelContent,ServiceStatus,SessionDrawer}`、Markdown 代码复制按钮修复、清空/删除双击 toast 确认与 Hero 居中胶囊布局恢复、`search-shell.ts` 中英 i18n。
6. **通用对话框视觉升级**：`UiDialog.{ts,vue}`（`subtitle` / `tone` / `layer` / `#icon`）与 `UiConfirmHost.{ts,vue}`（`modal-high` 与语义图标）；`Scripts/ui-conventions-baseline.json` `hardcoded_hex` 703 → 606。

**基线自动化检查**：
- 7 项仓库门禁全部 exit 0（`CheckStructureTree` 920/920、`CheckDocumentation` 143/143 + TODO 46/46、`CheckConfigRegistry`、`CheckDomainDeps` 0、`CheckVueParadigm` 89 个、`CheckUiConventions` hex 606、`CheckVersionConsistency` V3.7.44）。
- HF Space 红线扫描：仅命中 `maxRayDistance` 误报，无真阳性；`deploy/.env` 无开放代理配置。
- 后端 `uv run pytest -q`：**562 passed, 7 warnings, 24 subtests passed**。
- 前端 `typecheck` (0) / `eslint` (0) / `vitest run`：**141 files / 988 tests passed**。

---

## 三、Code Review 发现与修复方案

| 编号 | 级别 | 位置 | 根因分析 | 选定修复方案 |
|:---:|:---:|---|---|---|
| R1 | **Bug (中)** | `backend/api/spatial/utils.py` (`_collect_xy_recursive`) | 快路径只检查 `isinstance(coords, (list, tuple)) and len(coords) == 2`，未校验坐标元素为有限实数（排除 `bool`/`str`/`None`）。若混入一条畸形坐标 Feature，`np.asarray(xs, dtype=np.float64)` 会抛异常打挂整批重投影，破坏原有逐 Feature 错误隔离。 | 在 `_collect_xy_recursive` 中增加 `isinstance(x, (int, float)) and not isinstance(x, bool)` 与 `y` 同校验，非法坐标返回 `False` 安全回退至 `fallback_indices` 逐 Feature 处理。 |
| R2 | **Bug (低-中)** | `backend/api/spatial/operations/aggregation.py` | 方形网格向量化路径仅修正了 `under_x` / `under_y`（`px < x0`），遗漏对称上界 1-ULP 舍入（`px > x0 + grid_size` 或 `px >= x0 + grid_size` 且 `col + 1 < n_cols`），极端浮点误差下可能把严格位于相邻网格内的点误丢弃。 | 补充对称的 `over_x` / `over_y` 修正逻辑（当 `col + 1 < n_cols` 且 `px >= x0 + grid_size` 时进位并重算 `x0`/`x1`；`y` 同理）。 |
| R3 | **Bug (中)** | `backend/api/agent_chat/routes.py` (`get_available_models`) | `use_default_ai=True` 时把 `override_base_url_clean` / `override_api_key_clean` 置空，导致下方 `if cached_hit is None and not (override_base_url_clean or override_api_key_clean)` 把「默认 AI」模型列表写入全局平台 `CONFIG_KEY_AVAILABLE_MODELS`，可能污染普通平台模式 `/chat/config` 回退列表及模型偏好白名单校验。 | 条件追加 `and not use_default_ai`，避免跨通道污染平台缓存。 |
| R4 | **文档漂移** | `Docs/Architecture/basemap-catalog-redesign.md`、`Docs/Architecture/basemap-source-system.md` | 仍引用已迁移的旧路径 `common/basemap/basemapPresets.ts`。 | 更新为 `common/basemap/definitions/basemapPresets.ts`。 |
| R5 | **注释漂移** | `frontend/src/domains/common/chat/components/ChatPanelContent.ts` | 顶部职责注释仍写 `统一 confirm() 清空确认`，实际已按用户反馈恢复为双击 toast 确认。 | 同步顶部注释表述。 |
| R6 | **版本与索引** | `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md` | 暂存区包含 12-20~12-23 多批日志尚未归并版本，版本号仍停留在 `V3.7.44`。 | 归并更新为 `V3.7.45`（README 三处 + CHANGELOG 顶部 + 版本表恒定 3 行），并在 `project-structure.md` 补齐 12-20~12-23 日志索引。 |

**已核实无问题项（排除误报）**：
- Vue 3 模板对 `ChatSessionDrawer` / `ChatInputBar` / `ChatMessageList` / `ChatPanelContent` 中与 prop 同名的原型 getter 经 SSR 实测可从 `ctx.props` 正常读取，不退化为 `undefined`。
- `ChatMessageList.vue` 两处 `v-html` 均经 DOMPurify 白名单消毒（fail-closed）；`UiDialog` / `UiConfirmHost` / `Chat*` 均具备 `@media (pointer: coarse)` ≥40px 触屏热区，零 `transition: all` / `window.confirm`。
- `frontend/public/play/mote/index.html` 为纯本地 WebGL 沙盒，仅含 2 条 `og:image`/`canonical` 元标签外链与本地 AudioWorklet Blob worker，无追踪脚本、密钥或平台红线风险。

---

## 四、回归测试计划

- `backend/tests/test_spatial_performance_parity.py`：补充畸形字符串坐标不打挂同批合法 Feature 的回归用例，以及网格 1-ULP 边界不丢点验证（若有需要）。
- `backend/tests/test_agent_performance.py`：补充 `use_default_ai=True` 拉取模型时不写入全局平台 `CONFIG_KEY_AVAILABLE_MODELS` 的回归用例。
- 全仓 7 项门禁 + 后端全量 `pytest` + 前端 `typecheck` / `eslint` / `vitest` / `build` + 红线扫描。

---

## 五、实测验证结果

### Automated Verified（Agent 已实跑通过）

- **全仓 7 项门禁（全部 exit 0）**：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档条目 `920` · 磁盘文件 `920` · 漏登记 `0` · 幽灵条目 `0`
  - `python Scripts/CheckDocumentation.py --quiet` → 后端结构树 `143/143` · TODO 索引 `46/46` · 漏登记 `0`
  - `python Scripts/CheckConfigRegistry.py -q` → 全部通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 `89` 个全部通过
  - `python Scripts/CheckUiConventions.py` → 通过（`hardcoded_hex: 606`, `inline_svg: 12`, `select: 0`, `z_index: 0`）
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.45 · README 三处 + CHANGELOG 一致，版本表 3 行`
- **HF Space 平台红线扫描**：仅命中 `maxRayDistance`（体积云采样预算变量/文案，已知误报），无真阳性命中；`deploy/.env` 无开放代理配置。
- **后端全量测试**（`cd backend && uv run pytest -q`）：**564 passed, 7 warnings, 24 subtests passed**（含新增 `test_reproject_features_non_numeric_coords_fallback_isolated` 与 `test_default_ai_models_do_not_overwrite_platform_cache`）。
- **前端全量校验与构建**（`cd frontend`）：
  - `npm run typecheck`（`vue-tsc --noEmit`）→ **exit 0**
  - `npx eslint src --max-warnings=0` → **exit 0**
  - `npx vitest run` → **141 test files passed (141) · 988 tests passed (988)**
  - `npm run build` → **exit 0**（`✓ built in 14.39s`）

### Needs Real-Device / Manual Verification（待用户确认）

- 浏览器实测：AI 对话流式输出、多会话抽屉切换/重命名/双击删除、清空双击 toast 确认、Hero 居中胶囊与绿/蓝双主题下的 `UiDialog` / `UiConfirmHost` 视觉效果。
- 浏览器实测：落地页页脚 MOTE 3D 星球沙盒入口跳转与 WebGL 渲染表现。
- 移动端真机（iOS Safari / Android）：`Chat*` / `UiDialog` ≥40px 触控热区、自动粘底滚动与键盘弹出布局。
- 若部署容器未启用热重载，需重启后端使 `agent_chat` 连接池/缓存/`ReadTimeout` 防重试、`: connected` 首帧刷新及空间计算修复生效；管理员需在后台将挂起的默认模型（见 `2026-12-23-agent-stream-readtimeout-fix.md`）切至可用模型。

### 改动文件清单（本次审查与版本归并新增/修改）

- `backend/api/spatial/utils.py`
- `backend/api/spatial/operations/aggregation.py`
- `backend/api/agent_chat/routes.py`
- `backend/tests/test_spatial_performance_parity.py`
- `backend/tests/test_agent_performance.py`
- `frontend/src/domains/common/chat/components/ChatPanelContent.ts`
- `Docs/Architecture/basemap-catalog-redesign.md`
- `Docs/Architecture/basemap-source-system.md`
- `Docs/Guide/CHANGELOG.md`
- `Docs/Guide/project-structure.md`
- `README.md`
- `Docs/LLM_record/26-12/2026-12-23/2026-12-23-v3745-staged-review-and-consolidation.md`
