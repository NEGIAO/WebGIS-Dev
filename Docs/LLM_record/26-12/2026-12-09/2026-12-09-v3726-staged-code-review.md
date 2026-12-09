# 2026-12-09 V3.7.26 暂存区终审：版本归并 + 三项审查缺陷修复

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（内部迭代号 V3.7.26 / V3.7.27）统一归并为唯一版本 **V3.7.26**。前序两份过程日志保留原文件名与正文不改写，共同作为本版追溯链。

- **日期与时间**：2026-12-09 15:01 ~ 15:08
- **任务等级**：L2（常规：缺陷修复 + 文档口径收敛；无目录调整、无依赖增删、无数据库结构变更）
- **审查对象**：暂存区 41 个文件（34 改 / 7 增），净增 943 行 / 删 72 行

---

## 一、问题分析

### 1.1 核心症状

暂存区由多轮并行迭代叠加而成，终审发现三类问题：

1. **版本口径失效**：README 版本演进表 4 行（V3.7.27 / 26 / 25 / 24），新登记的 `CheckVersionConsistency.py` 实测 FAIL；暂存 README 与 CHANGELOG 写 V3.7.27，与用户指定本版 V3.7.26 不符。
2. **单测环境耦合**：`test_admin_quota.py` 的两个扣减用例不 mock L2 配置读取，直接读运行时 `system_config`。本机管理面板已将 `api_admin_daily_quota` 写为 `999`，终审全量跑测时 2 项断言失败（得到 999 而非默认 9999）——单测结论依赖开发者本机数据。
3. **dev 脚本缺口**：新增 `npm run dev:reset` 直接 spawn `vite --force`，绕开 `predev` 的 `ensure-dev-port.mjs` 守卫；若 5173 被上次未退干净的 Vite 占用，会落到 5174，与手机书签/局域网调试写死的 5173 不一致。

### 1.2 根本原因

| # | 根因 |
|---|---|
| 1 | V3.7.25 终审后新增 V3.7.26 / V3.7.27 两个版本条目，README 表未同步删最旧行；版本一致性门禁刚落地即被违反。 |
| 2 | `get_role_daily_quota()` 在函数内从 `system_config` 读值，测试只 mock 了映射层三个用例，扣减层的 `_patched()` 未 mock 同一读取点。 |
| 3 | npm 只对 `pre<script>` 做生命周期挂钩；新增脚本名 `dev:reset` 对应的钩子应为 `predev:reset`，但 `package.json` 未声明。 |

### 1.3 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| 文档 / 版本 SSOT | `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/TODO/`、`Docs/Guide/*-structure.md` | 构建期 `__APP_VERSION__` 与发布版本错报；门禁 FAIL |
| 后端配额 | `backend/tests/test_admin_quota.py` | 全量回归不可复现、CI 随机红灯 |
| 前端工具链 | `frontend/package.json`、`frontend/scripts/reset-vite-cache.mjs` | `dev:reset` 端口不稳定 |
| 本批其余改动 | 后端 6 文件 / 前端 15 文件 / 脚本 2 文件 | 终审未发现阻断缺陷，逐块核对通过 |

### 1.4 模块关系（变更后）

```mermaid
flowchart TD
    subgraph DOC["版本 SSOT"]
        RD["README 简介行 / 版本表 / 页脚"]
        CL["CHANGELOG 首条"]
        VG["CheckVersionConsistency.py"]
        RD --> VG
        CL --> VG
        VG -->|"V3.7.26 + 3 行"| OK["门禁 OK"]
    end

    subgraph BE["后端配额链路"]
        SC["system_config.api_admin_daily_quota"]
        M["get_role_daily_quota"]
        C["_consume_api_quota_sync"]
        T["test_admin_quota._patched"]
        SC --> M --> C
        T -.->|"mock 配置读取（隔离本机值）"| M
    end

    subgraph FE["前端工具链"]
        P["npm run dev:reset"]
        PRE["predev:reset → ensure-dev-port"]
        RS["reset-vite-cache.mjs"]
        V["vite --force @ 5173"]
        P --> PRE --> RS --> V
    end
```

---

## 二、修改内容

### 2.1 终审修复 A：版本归并

- README 三处（简介行 / 版本表首行 / 页脚）统一为 V3.7.26；版本演进表由 4 行收敛为 3 行（V3.7.26 / V3.7.25 / V3.7.24）。
- CHANGELOG 顶部两条（V3.7.27 / V3.7.26）合并为一条 V3.7.26 终审条目，附三份日志链接；补版本归并说明。
- 本批代码注释、结构树注释、TODO 销项标记中的 `V3.7.27` 全部改为 `V3.7.26`；历史日志与历史迭代号（属 V3.7.15 / V3.7.22 等旧批次）不改写。

### 2.2 终审修复 B：单测隔离

`AdminQuotaConsumeTests._patched()` 增加第 4 个 patch：`api.auth.system_config._get_system_config_value_sync` 返回空串，使两个扣减用例断言「缺省 9999」而非开发机当前值。两处调用点由三参数解包改为四参数。

### 2.3 终审修复 C：dev:reset 端口守卫

`frontend/package.json` 增加 `"predev:reset": "node scripts/ensure-dev-port.mjs"`，与 `dev` 的 `predev` 同口径：`dev:reset` 启动前先清理 5173 僵尸进程，保证脚本产出的 dev server 与既有手机书签一致。

### 2.4 本批其余改动（前序任务产出，终审确认保留）

1. **API Key 自动回填**：`new-password` + 独立 `name`，挂载后清空非个人 Key 模式草稿；未填 Key 保存时提交 `clear_personal_key`。
2. **管理员配额**：两处豁免移除 + 默认 9999（L2 可配）+ 管理面板卡片；修复角色二次归一化降级。
3. **今日用量**：游客按 `guest_uid` 查询 `api_usage_daily`，修正恒 0 与限额错配。
4. **版本与路由**：`/api/info` 改 `app.version`；`_iter_registered_routes()` 展开 FastAPI 0.165 的 `_IncludedRouter` 占位，恢复 126 条路由。
5. **工程收口**：OL 桶导入改子路径 + ESLint 禁令；`DEFAULT_OL_ZOOM` 单点定义；新增 `dev:reset`。

### 2.5 本轮 Code Review 新增修复 D：自动回填守卫判据错误

`ChatConfigPanel.ts` 的挂载清空逻辑原判据为 `this.config.isDirectMode`，而 `isDirectMode = isDefaultAIMode || isPersonalMode`：

- **症状**：默认 AI 模式（最常见的免费模式）被一并跳过，浏览器自动回填的旧 Key 留在草稿里；
- **后果**：保存时 `personalApiKey` 非空 → 走个人 Key 分支 → 用户被静默切到个人 Key 模式并携带错误 Key，正是本缺陷要修的场景；
- **修复**：判据改为 `this.config.isPersonalMode`（只有个人 Key 模式的合法草稿才保留），并在注释中写明两者差异，防止后人改回。

### 2.6 本轮 Code Review 新增修复 E：版本门禁页脚正则过宽

`CheckVersionConsistency.py` 的页脚正则原为 `V?(\d+\.\d+\.\d+)\s*·`，会在 README 出现「`<sub>` 内含版本号」的其他行时误采（当前 README 恰好只有页脚带版本，故未暴露）。已收紧为 `<sub>\s*V?(\d+\.\d+\.\d+)`，只匹配以版本开头的 `<sub>` 行。

### 2.7 本轮 Code Review 补充：两份日志的性能指标章节

按 Force_command §6「性能指标」为必含章节（无数据写「未实测」），`2026-12-09-admin-quota-deduction-fix.md` 与 `2026-12-09-api-key-autofill-fix.md` 原缺该章，已补入并顺延后续章节编号。

### 2.8 本轮 Code Review 新增修复 F：配额输入框实际无样式

`ApiManagementPanel.vue` 的「游客 / 注册用户 / 管理员每日限额」三个输入框引用 `class="key-input"`，但该类的完整定义只存在于 `ApiKeysManagementPanel.vue` 的 `<style scoped>` 中，**跨组件不生效**；本组件内仅有 `.config-item .key-input { max-width: 100% }`。结果三个输入框是**无内边距、无边框、无聚焦态**的原生控件。

- **修复**：在 `ApiManagementPanel.vue` 补齐 `.config-item .key-input` 外观（`min-height: 40px` 触达高度、10px 内边距、8px 圆角、品牌色聚焦环），颜色一律走令牌，避免触发 `CheckUiConventions` 的硬编码色值棘轮。
- **顺带收益**：新增的「管理员每日限额」输入框自动获得触屏 ≥40px 基线（§3 移动端基线要求），既有两个输入框同步修复。

---

## 三、修改原因

| 改动 | 动机 |
|---|---|
| 版本归并 | 单次提交只对应一个版本号；`__APP_VERSION__` 由 README 简介行机器读取，口径必须唯一 |
| 单测隔离 | 单测断言默认值时不得读取运行时可变配置，否则结果随使用者本机状态漂移 |
| 端口守卫 | 新 dev 入口必须复用既有端口保证，否则重置缓存后反而连不上常用地址 |
| 代码注释归一 | 终审交付物中不得残留未交付的内部迭代号（前序终审已确立的口径） |

---

## 四、影响范围

- **构建 / 版本展示**：前端 `__APP_VERSION__`、`/api/config/public`、`/api/info` 三处均指向 V3.7.26。
- **后端测试**：仅测试夹具变更，生产代码与运行时行为不变；用户已设置的 `api_admin_daily_quota=999` 仍按 L2 覆盖生效，不被测试或归并改写。
- **开发体验**：`dev:reset` 现在会先执行 `ensure-dev-port.mjs`，行为与 `npm run dev` 一致；不影响生产构建。
- **无变更面**：数据库结构、依赖清单、部署配置基线、配置 key 均未在终审中改动。

---

## 五、解决方案

### 5.1 单测隔离方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 断言改为读运行时值 | 期望值随 `system_config` 变化 | ❌ 失去「默认 9999」回归能力 |
| **B. mock 配置读取（选用）** | `_patched()` 追加 patch，返回空串走默认分支 | ✅ 断言稳定，映射层的覆盖用例仍单独验证 L2 语义 |
| C. 临时改开发库配置 | 跑测前后写回原值 | ❌ 污染真实数据，失败时无法恢复 |

### 5.2 端口守卫方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 在 mjs 内复制端口清理逻辑 | 脚本内再实现一遍 | ❌ 与 `ensure-dev-port.mjs` 双写，后续漂移 |
| **B. 声明 `predev:reset` 钩子（选用）** | npm 生命周期自动先跑既有脚本 | ✅ 零逻辑重复，与 `dev` 行为一致 |

### 5.3 实施步骤

1. 逐块审读 41 个暂存文件 diff，按阻断 / 重要 / 一般分级列清单。
2. 先跑工具链取客观证据（版本门禁、后端单测、前端 tsc/eslint/test/build、import gate）。
3. 修三项缺陷 + 版本口径收敛。
4. 终审复验全部门禁与测试，写日志与交接块。
5. **不执行任何 Git 写操作**；改动留在工作区由用户自行 `git add` / 提交。

---

## 六、性能指标

未实测。定性影响：版本门禁从 FAIL 转 OK；`dev:reset` 首步增加一次本机端口探测（netstat/lsof，毫秒级），无运行期代价。

---

## 七、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 后端全量单测 | `backend/.venv/Scripts/python.exe -m pytest -q` | **234 passed / 0 failed**（含本批新增 `test_admin_quota` / `test_api_usage_subject` / `test_api_info_route_expansion` 共 8 项） |
| 前端类型检查 | `npx vue-tsc --noEmit` | 通过，0 错误 |
| 前端规范 | `npx eslint src/` | 0 error / 0 warning |
| 前端单测 | `npm test`（vitest run） | **8 文件 / 37 项全绿** |
| 前端构建 | `npm run build` | 通过（18.10s；存量 chunk 体积告警不影响） |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | **OK V3.7.26**，版本表 3 行 |
| 结构树 | `python Scripts/CheckStructureTree.py` | 793 条目 = 793 文件，漏登记 0 / 幽灵 0 |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | B1–B4 / F1–F3 全通过（catalog 162 key） |
| UI 约定 | `python Scripts/CheckUiConventions.py` | 四项指标持平基线（84 / 19 / 65 / 990） |
| 后端导入门禁 | `python backend/scripts/check_app_import.py` | 126 条路由，核心路由断言通过 |
| 脚本语法 | `node --check frontend/scripts/reset-vite-cache.mjs` | 通过 |
| 平台红线 1–8 | Grep 工具逐目录扫描 `backend/`、`deploy/`、`frontend/src/`、`.github/` | 前三目录零命中；`frontend/src/` 命中 20+ 处均为体积云 raymarch 的 `u_maxRayDistance`（`xray` 子串），属规范 §11.2 已登记假阳性 |
| 平台红线 9 | `deploy/.env` 检查 `ALLOW_PRIVATE_HOSTS=true` / `ALLOWED_HOSTS=*` / `RATE_LIMIT=0` | 零命中，生产基线未被破坏 |

> 工具说明：当前 shell 无 `rg`，`rg ... || echo REDLINE-CLEAN` 会因命令缺失而误报全绿；本次改用检索工具逐目录核对，结论以逐条命中来源为准。

### 待用户实机验证

1. **dev:reset**：执行 `npm run dev:reset`，确认 Vite 落在 5173（而非 5174+），且 `node_modules/.vite` 已重建。
2. **管理员配额**：管理面板「API 配额设置」显示管理员 9999（若本机已手动设为 999 则显示 999，属 L2 覆盖生效）；发起一次 API 调用后「今日 API 配额」上涨。
3. **API Key 填写**：打开 Agent 设置面板确认 Key 框为空；如需个人 Key 重新填写并保存，刷新后仍为空属预期（避免自动回填），个人 Key 模式由后端 `has_personal_key` 判定。

---

## 八、变更文件清单

### 8.1 终审直接改动

| 文件 | 说明 |
|---|---|
| `README.md` | 三处版本号 V3.7.27 → V3.7.26；版本表 4 → 3 行（合并首两条、删最旧行） |
| `Docs/Guide/CHANGELOG.md` | 首两条合并为 V3.7.26 终审条目，附三份日志链接 |
| `backend/tests/test_admin_quota.py` | `_patched()` 增加 L2 配置 mock，隔离运行时值；注释版本归一 |
| `frontend/package.json` | 新增 `predev:reset` 生命周期钩子 |
| `backend/api/{admin,api_management}.py`、`backend/api/auth/{constants,quota}.py` | 注释版本归一 V3.7.27 → V3.7.26（无逻辑改动） |
| `backend/tests/test_api_info_route_expansion.py`、`test_api_usage_subject.py` | 文档字符串版本归一 |
| `frontend/src/domains/common/user/components/ApiManagementPanel.ts` | 注释版本归一 |
| `frontend/src/domains/common/chat/components/ChatConfigPanel.ts` | **本轮审查修复 D**：挂载清空判据 `isDirectMode` → `isPersonalMode` |
| `frontend/src/domains/common/user/components/ApiManagementPanel.vue` | **本轮审查修复 F**：补齐配额输入框样式（`min-height: 40px` + 聚焦环，颜色走令牌） |
| `Scripts/CheckVersionConsistency.py` | **本轮审查修复 E**：页脚正则收紧为 `<sub>Vx.y.z` |
| `Docs/LLM_record/.../2026-12-09-admin-quota-deduction-fix.md`、`...-api-key-autofill-fix.md` | **本轮审查补充**：补「性能指标」章节并顺延编号 |
| `Docs/Guide/backend-structure.md`、`Docs/TODO/bugfix-optimization-plan.md` | 结构树注释 / 销项标记版本归一 |
| 本日志 | 终审分析、修复、验证与交接 |

### 8.2 本批暂存区其他文件

分四组：① 后端配额与路由（`constants.py` / `quota.py` / `admin.py` / `api_management.py` / `app.py` / `check_app_import.py` / 3 个新增测试）；② 前端 Chat 与用户中心（`ChatConfigPanel.{vue,ts}` / `personalConfig.ts` / `admin.ts` / `ApiManagementPanel.{ts,vue}` / `AdminControlPanel.vue`）；③ 前端工程（`eslint.config.js` / `package.json` / `reset-vite-cache.mjs` / OL 子路径导入 6 处 / `urlConstants.ts` / 两个 composable）；④ 文档与脚本（`CheckVersionConsistency.py` / 三份 structure / CHANGELOG / TODO / 两份前序日志）。各文件具体职责见对应前序日志与 CHANGELOG V3.7.26 条目。

---

## 九、遗留与风险

1. **改动未暂存**：终审修复与文档归并落在工作区（git status 显示 `MM` / `AM`），用户需自行 `git add -A` 后提交；Agent 未执行任何 Git 写操作。
2. **运行时配额值未被测试改写**：本机 `api_admin_daily_quota=999` 是用户经面板设置的有效 L2 覆盖；终审未重置，若期望恢复 9999 需在面板手动改回。
3. **`_iter_registered_routes` 与 `check_app_import.py::_iter_routes` 为两份等价实现**：因后者需在缺三方依赖环境下独立 import，暂未合并；后续若 FastAPI 路由占位结构再变，需同步两处，已记 TODO。
4. **新增 `CheckVersionConsistency.py` 尚未纳入自动化 CI**：本轮已手工执行并全绿；是否挂进 workflow 属部署面决策，未越权改动。
5. **`dev:reset` 的发版旧 chunk 404 场景仍无整页 reload 兜底**（前序 `useLazyModules.ts` 注释已列明），属产品决策，未纳入本批。
6. **自动回填仍有「挂载后才填充」的残余窗口**：`nextTick` 清空只能覆盖「填充早于挂载」；若浏览器在挂载后异步回填且不触发 `input`，草稿仍可能被写入。彻底方案是改为受控 `:value` + 显式 `onInput`，属组件级重构，未在本批展开；已在此记录，实机若复现再立项。
7. **管理员配额语义变更需用户知悉**：admin 由「无限额」变为「每日 9999（L2 可配）」，触顶后与其他角色一样返回 429。属产品语义调整，已在 CHANGELOG 第 2 条与 README 摘要中写明。
