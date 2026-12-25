# V3.7.49 暂存区 Code Review 与版本归并

- **日期与时间**：2026-12-25 12:05（Asia/Shanghai）
- **基线版本**：`V3.7.48`（HEAD `537f9ce5f`）→ 归并目标版本：**`V3.7.49`**
- **执行约束**：不执行任何 Git 写操作（不改暂存区、不提交、不推送）；保留暂存区全部既有改动；仅修复本轮 Review 确认的缺陷并同步文档与版本号。

---

## 一、任务目标与验收标准

1. 按 [`Force_command.md`](../../../Force_command.md) 对暂存区 98 个文件的超大模块拆分重构做静态与运行时代码审查：后端 6 个大模块拆包、前端 9 个大模块拆分，重点核查「零行为变更、零破坏外部导入与测试契约、零门禁回退」是否成立。
2. 修复审查中确认的真实缺陷（不引入与拆分无关的改动）。
3. 将多次不规范的暂存区改动统一归并为正式版本 **`V3.7.49`**：同步根 `README.md` 三处（当前版本、版本演进表首行且保持恒定 3 行、页脚）、`Docs/Guide/CHANGELOG.md` 顶部条目及 `Docs/Guide/project-structure.md` 日志索引。
4. 最终编辑后重新运行 7 项仓库门禁、前后端检查/测试/构建并回填实测结果。

---

## 二、审查方法与结论

### 2.1 后端（AST 符号 / 函数体 / 路由集合比对 + 全量 pytest）

- **符号完整性**：以 `git show HEAD:<旧文件>` 解析顶层函数/类/赋值名，与拆分后全部包内文件求并集核对，6 个旧模块的顶层符号**缺失数为 0**；新增符号仅为门面 `_pkg/_routes/_upstream`、路由注册函数与 `OnlineUserTrackerChallengeMixin` 混入类。
- **函数体差异**：对同名函数做去掉文档字符串与行号的 AST 对比，差异仅出现在两类位置：① 门面动态解析（`_pkg()/ _routes()/ _upstream()` 取代直接全局引用，以保留单测 `monkeypatch` 穿透）；② `sqlite_recovery.recover_sqlite_database` 的 `.dump/.recover` 重试循环被原样抽为 `_attempt_logical_rebuild`（`break` 改为返回首候选，异常分支与清单落盘顺序一致），已逐行核对等价。
- **路由契约**：解析拆分前后 `@router.*` 与 `router.add_api_route` 的「(前缀, 方法, 路径)」集合：`agent_chat` 16/16、`auth` 26/26、`statistics` 15/15、`realtime_stats` 7/7 **完全一致**；`check_app_import.py` 141 条路由通过。
- **状态单实例**：`_online_tracker`、`_BACKGROUND_TASKS`、`_CHAT_ENDPOINT_CACHE`、`_MODELS_CACHE`、`_IP_LOCATION_CACHE`、broadcaster 全局量均由唯一模块持有，跨模块访问走门面或 `_pkg()/ _routes()` 动态查找。
- **后端测试**：`uv run pytest -q` 全量通过（647 passed）。

### 2.2 前端（9 个拆分模块 + 门禁 / 类型 / lint / 单测 / 构建）

- 拆出函数/导出键集合核对：`useHomeTocAndAttributeActions`（46 个函数）、`useUserLayerActions`（返回键完全一致）、`ChatPanelContent`、`ThreeGeospatialPipeline` / `CloudShadowPass`（类成员仅纹理加载私有方法迁入 `cloudTextureLoader.ts`）、`LandingView` / `AdminControlPanel` / `LayerControlPanel` / `GeorefStudio`。
- 生命周期与清理：逐项核对 `onMounted/onBeforeUnmount`、观察器 `disconnect*`、定时器、窗口监听与 `dispose*` 的迁移归属，未发现泄漏或重复绑定。
- 组件通信：`<script setup>` 子组件的 `defineProps/defineEmits` 与父模板事件名一一对应（`vue-tsc` 通过）；共享样式限定在 `.admin-layout` / 父级 `:deep()` 作用域内。

### 2.3 本轮确认并修复的缺陷

- **[P1 功能缺陷] `AdminControlPanel.ts` 新增表单回调写错响应式层级**（拆分引入）：
  - 位置：`frontend/src/domains/common/user/components/AdminControlPanel.ts` 的 `updateAgentDraftField` / `updateInsertField`。
  - 现象：旧模板经 `v-model="agentConfigDraft.xxx"` / `v-model="insertRowData[col.name]"` 由 Vue 模板代理自动解包 `ref` 并写入 `.value`；拆分后子页签（`AdminAgentTab` / `AdminDatabaseInsertForm`）改为 `emit('update-draft' | 'update-insert-field')` 回调，但回调体写成 `(this.settings.agentConfigDraft as Record<string, any>)[key] = value` 与 `(this.table.insertRowData as Record<string, any>)[colName] = value`，实际是往 `Ref` 实例对象本身挂属性而非写入 `.value`。
  - 影响：① 模型与地图页签所有文本/数字/多行输入在界面上不更新，保存时 `buildSavePayload` 仍读取旧的 `agentConfigDraft.value`，配置保存无效；② 数据管理页签「新增记录」表单输入不生效，`handleInsertRow` 读到空值。
  - 修复：改为写入 `.value`（`this.settings.agentConfigDraft.value[key] = value`、`this.table.insertRowData.value[colName] = value`），并补注释说明 `ref` 契约。
- **审查结论**：除上述 1 项 P1 外，其余拆分点未发现可复现的行为回归；后端 6 模块与前端其余 8 模块等价性成立。

---

## 三、版本归并与文档同步

- `README.md`：当前版本 `V3.7.49`、版本演进表新增 `V3.7.49` 行并保持 3 行（移除 `V3.7.46` 行）、页脚 `V3.7.49 · 开发中 · 最后更新 2026-12-25`。
- `Docs/Guide/CHANGELOG.md`：新增 `V3.7.49 (2026-12-25)` 顶部条目，记录「暂存区整批整合为唯一版本」、拆分清单、Review 修复与验证摘要。
- `Docs/Guide/project-structure.md`：`2026-12-25` 目录登记本日志（2 篇）与既有模块化拆分日志。
- `Docs/LLM_record/26-12/2026-12-25/2026-12-25-large-module-modularization-refactor.md`：更正归并版本说明（原「不升级版本号」已由 V3.7.49 归并收敛），补充本审查日志链接。

---

## 四、验证结果

### 4.1 改动文件（本轮新增/修改，未触碰 Git 暂存区）

- `frontend/src/domains/common/user/components/AdminControlPanel.ts`（P1 修复）
- 文档：`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、既有拆分日志
- 新增本日志：`Docs/LLM_record/26-12/2026-12-25/2026-12-25-v3749-staged-review-and-consolidation.md`

### 4.2 Automated Verified（最终编辑后实跑）

- **仓库门禁（7/7 通过）**：
  - `python Scripts/CheckStructureTree.py --quiet` → `文档条目 950 · 磁盘文件 950 · 漏登记 0 · 幽灵条目 0`
  - `python Scripts/CheckDocumentation.py --quiet` → `文档 181 · 磁盘 181 · 漏登记 0 · 幽灵条目 0`、`顶层方案 46 · 漏索引 0`
  - `python Scripts/CheckConfigRegistry.py -q` → `配置登记门禁全部通过`
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → `范式化组件：89 个 · 全部通过`
  - `python Scripts/CheckUiConventions.py` → `z-index 0 / 原生 <select> 0 / 内联 <svg> 12 / 硬编码十六进制色值 435`（与基线持平）
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.49 · README 三处 + CHANGELOG 一致，版本表 3 行`
  - `backend/.venv/Scripts/python.exe -m pytest Scripts/tests/test_maintenance_gates.py -q` → `13 passed, 1 warning, 11 subtests passed in 2.95s`
- **后端**：
  - `uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`、`[OK] 路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `uv run pytest -q -p no:cacheprovider` → `647 passed, 3 warnings, 24 subtests passed in 8.35s`
- **前端**：
  - `npm run typecheck` → `vue-tsc --noEmit` 0 错误（P1 修复后重跑通过）
  - `npx eslint src --max-warnings=0` → 退出码 0
  - `npx vitest run` → `Test Files 148 passed (148) / Tests 1057 passed (1057)`
  - `npm run build` → `built in 16.47s`；入口 `dist/assets/index-ChUM_9y1.js` = `179.47 kB`（gzip `60.03 kB`）、入口样式 `dist/assets/index-DfUiayVj.css` = `62.98 kB`
  - `npm run check:basemap-catalog` → `OK 294 presets, 20 AMAP + 30 Google combos, 28 recommended`
  - `npm run check:layer-definitions` → `OK 309 definitions, orders 1..309, stacks resolve`
  - `npm run shaders:check` → `校验通过:5 个 shader 的 bundle 与 public 镜像均一致`
- **Git 状态**：未执行任何暂存/提交/推送操作；本轮改动仅体现在工作区（`AdminControlPanel.ts` 修改、`README.md`/`CHANGELOG.md`/`project-structure.md` 及两篇日志修改，其中新建日志为未跟踪文件，待用户复核后自行纳入提交）。

### 4.3 Needs Real-Device / Manual Verification

- 管理后台：模型与地图页签编辑并保存后配置持久化生效；数据管理页签「新增记录」输入实时回显且可插入。
- 其余拆分模块的浏览器交互回归项见 [`2026-12-25-large-module-modularization-refactor.md`](2026-12-25-large-module-modularization-refactor.md) §4.4。
