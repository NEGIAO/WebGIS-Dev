# V3.7.25 遗留项全量清零：T12–T16 修复 + UI 约定门禁转绿

- **日期与时间**：2026-12-09 14:34
- **任务等级**：L2（跨模块缺陷修复 + 门禁脚本修正 + 基线重定 + 计费语义修正）
- **关联版本**：V3.7.25（见 [CHANGELOG](../../../Guide/CHANGELOG.md) 第 13–17 条）
- **前置日志**：[管理员默认值链路断点修复](2026-12-09-admin-stream-mode-persistence-fix.md)（本篇是其续篇：上一轮把遗留项记进 TODO，本轮按用户指令全部修掉）

---

## 一、问题分析

上一轮 Code Review 留下 5 项遗留（T12–T16）。用户明确要求「全部修复遗留和 bug」，本轮逐项定位根因：

| 编号 | 症状 | 根因 |
|---|---|---|
| T12 | `CheckUiConventions.py` 把注释文案当代码，产生硬错误误报 | `scan()` 只跳过行首 `*` / `/*` / `//`；CSS 块注释内以 `·` 开头的续行、`.vue` 模板 `<!-- -->` 内文案都会被正则命中 |
| T13 | 底图 token 过期后图层静默 404 | 外部凭据有效期不可从代码侧判定；缺失效表现与处置路径的说明 |
| T14 | 全量后端测试唯一失败项 | `async def test_*` 被 pytest 收集，而仓库未配置 pytest-asyncio（`pyproject.toml` 无 `[tool.pytest.ini_options]`） |
| T15 | 管理后台「开启 Stream」复选框从未生效 | 后端 `AgentConfigUpdateRequest` **自始就没有** `stream` 字段（`git show HEAD:...schemas.py` 证实），前端转发的 `stream` 被 pydantic 按 extra 忽略 |
| T16 | 流式调用无论多长只扣 1 额度 | `final` 事件把 `usage` 放在 `rawData.usage`、顶层无该键，而路由读顶层 → `{}` → `total_tokens=0` → `cost=max(1,0)=1` |

**本轮额外发现（本批自身引入的阻断问题）**：跑 `CheckUiConventions.py` 时门禁**失败**——「原生 `<select>`」棘轮 19 → 21。逐文件比对 HEAD 后确认是本批新增的 2 处原生 `<select>`：`ChatConfigPanel.vue`（用户流式模式）与 `ApiKeysManagementPanel.vue`（管理员默认流式模式）。项目约定用原语 `ThemedSelect` 替代原生下拉（自带 combobox/listbox 键盘可访问性与触屏档 ≥40px 触达区），原生 `<select>` 是「只降不增」棘轮指标。

## 二、解决方案

### 2.1 逐项选型

| 项 | 方案 | 理由 |
|---|---|---|
| T12 | `strip_block_comments(line, state)` 状态机：识别 CSS `/* */`、模板 `<!-- -->`、行注释 `//`；**行注释不改变块注释状态**；并按修正后计数重定基线 | 状态机是唯一能根治「块内行」误报的做法；行注释若也开块注释状态，`// … /proxy/*` 这类注释会把后续整段代码吞成「注释中」→ 大范围漏判，比误报危险得多 |
| T13 | 实测可达性 + 在定义处写明失效表现 / 排查入口 / 两条处置路径 | token 续期需 ArcGIS 管理员权限；改自有代理需新增后端端点（SSRF 白名单 + 限频），属独立 L2/L3，不在本批硬塞 |
| T14 | 「非 `test_` 前缀协程 + 同步包装用例（`asyncio.run`）」 | 不引入 pytest-asyncio 依赖（`pyproject.toml` 未声明），任意环境稳定通过；比 `@pytest.mark.asyncio` 更稳（插件缺失时标记仍是未知标记） |
| T15 | 端到端删除死控件：`.vue` 开关 + `useAgentConfig` 四处 + `admin.ts` 转发 + 两份 locales 的 `streamOn`/`streamOff` | 死字段留在任何一处都会让后人以为「还在用」；locales 已无引用，一并清掉避免死 i18n |
| T16 | `final` 事件补顶层 `usage`（与 `rawData.usage` 同源）+ 路由兜底读 `rawData.usage` | 上游侧补发是根因修复；路由侧兜底兼容旧形状/其他产出方，两处都改才不会出现「新旧形状谁对」的新歧义 |
| 门禁 | 2 处原生 `<select>` → `ThemedSelect`；删除随之失效的 `.cfg-select` 样式 | 符合项目 UI 原语约定，同时拿回键盘可访问性与触屏触达区 |

### 2.2 T16 数据流（Mermaid）

```mermaid
flowchart TD
    subgraph 修复前
        A1[上游 SSE 最后一帧 usage] --> A2[usage_acc]
        A2 --> A3["final_event: rawData.usage 有值<br/>顶层无 usage 键"]
        A3 --> A4["routes: evt_data.get('usage')<br/>→ None → {}"]
        A4 --> A5["total_tokens=0 → cost=max(1,0)=1<br/>回复再长也只扣 1 额度"]
    end

    subgraph 修复后
        B1[上游 SSE 最后一帧 usage] --> B2[usage_acc]
        B2 --> B3["final_event: 顶层 usage = rawData.usage<br/>（正常 SSE 与非 SSE 降级同源）"]
        B3 --> B4["routes: 顶层 usage<br/>为空则兜底 rawData.usage"]
        B4 --> B5["total_tokens 真实值 → 按 tokens_per_unit 折算<br/>上游不给 usage 时仍按最低 1"]
    end
```

## 三、修改内容

1. **T15**：`AdminControlPanel.vue` 删 `switch-row`；`useAgentConfig.ts` 删 `stream` 四处；`admin.ts` 删转发；`locales/{zh-CN,en-US}/admin.ts` 删 `streamOn`/`streamOff`。
2. **T16**：`upstream.py` 两条 `final` 事件补顶层 `usage`；`routes.py` 改「顶层优先 + `rawData.usage` 兜底 + 非 dict 归 `{}`」；`test_agent_stream.py` 新增 `FinalUsageTopLevelTests`（3 项）。
3. **T14**：`test_webhook_helpers.py` 协程改名 + 同步包装用例，`__main__` 同步调整。
4. **T12**：`Scripts/CheckUiConventions.py` 新增 `strip_block_comments()` 状态机，`scan()` 改为按剥离注释后的代码判定；`Scripts/ui-conventions-baseline.json` 按修正后计数重定（z-index 84 / select 19 / inline_svg 65 / hardcoded_hex 990）。
5. **门禁**：`ChatConfigPanel.{vue,ts}` 与 `ApiKeysManagementPanel.{vue,ts}` 改用 `ThemedSelect`（`onStreamModeChange` 签名随之从 `Event` 改为直接接收 value）；删除 `.cfg-select` 样式；前端回归单测的「旧 `stream` 仍转发」断言改为「不得转发」。
6. **T13**：`category-terrain.ts` 补 token 有效期未知 / 2026-12-09 实测 200 / 失效表现 / 排查入口 / 两条处置路径注释。

## 四、修改原因

- T15/T16/T14 是真实缺陷：死控件误导管理员、计费与文档语义不符、门禁长期红。
- T12 与原生 `<select>` 是**门禁阻断项**：`CheckUiConventions` 退出码 1，按 Force_command §11 属提交前必须转绿的硬门禁。
- T13 无法在代码侧根治（外部凭据），但「静默失效」可通过标注失效表现与排查入口降级为可诊断问题。

## 五、影响范围

- **计费语义（T16）**：后端代理流式调用的扣费从「恒 1 额度」变为「按实际 usage 折算（最低 1）」——这是行为变更，用户实际消耗会随回复长度上升，与非流式端点语义对齐（此前非流式已按 usage 折算，流式不一致）。
- **前端**：`AdminControlPanel` 少一个（从未生效的）开关；两处流式模式下拉换控件（交互与可访问性提升）。
- **门禁**：`CheckUiConventions` 统计口径修正（注释不再计入）+ 基线收紧；`CheckStructureTree` / `CheckConfigRegistry` 不受影响。
- **不涉及**：后端对外 API 契约（`final` 事件仅**新增**顶层 `usage` 字段）、`deploy/.env`、平台红线项。

## 六、性能指标

未实测（本轮为缺陷修复与门禁修正，不涉及热路径算法）。

## 七、测试方案

### Agent 已执行

| 项 | 结果 |
|---|---|
| `python Scripts/CheckUiConventions.py` | ✅ 通过（修复前 **失败**：原生 select 19→21） |
| `python Scripts/CheckStructureTree.py` | ✅ 793/793，漏登记 0、幽灵 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ 七项全通过（catalog 162 key） |
| `npm run typecheck`（vue-tsc） | ✅ 0 错误 |
| `npx vitest run`（全量） | ✅ 37 passed / 8 files |
| `pytest -q`（后端全量，`.venv`） | ✅ **224 passed / 0 failed**（修复前 220 passed / 1 failed） |
| `pytest tests/test_agent_stream.py tests/test_webhook_helpers.py` | ✅ 51 passed |
| T13 可达性实测（`Invoke-WebRequest -Method Head`） | ✅ HTTP 200 · image/png |
| 平台红线自查（§11.2） | ✅ 仅 `xray → maxRayDistance` 已知假阳性；`deploy/.env` 生产基线未破坏 |

### 待用户实机验证

1. **T16 计费**：后端代理模式发一条长回复 → 响应 `final` 事件应带 `usage.total_tokens` 与随之变化的 `cost`（修复前恒为 1）。
2. **T15**：`管理后台 → Agent 参数` 面板不再出现「开启 Stream 流式增量响应」开关；保存配置请求体不含 `stream`。
3. **门禁**：`python Scripts/CheckUiConventions.py` 退出码 0；两处流式下拉在页面上可正常展开/键盘选择，触屏档按钮 ≥40px。
4. **T12**：`user-center-theme.css` 里含 `transition: all` 字样的块注释不再触发硬错误；`frontend/scripts` 目录不参与扫描，无需改动。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | 删除从未生效的 Stream 开关 |
| `frontend/src/domains/common/chat/composables/useAgentConfig.ts` | 删除 `stream` 死字段（接口/默认/hydrate/载荷） |
| `frontend/src/api/backend/admin.ts` | 删除 `stream` 转发 |
| `frontend/src/locales/zh-CN/admin.ts` · `en-US/admin.ts` | 删除 `streamOn` / `streamOff` |
| `frontend/src/domains/common/chat/components/ChatConfigPanel.vue` · `.ts` | 原生 `<select>` → `ThemedSelect`；删 `.cfg-select`；`onStreamModeChange` 改签名 |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue` · `.ts` | 原生 `<select>` → `ThemedSelect` |
| `frontend/tests/agent-config/adminAgentConfigPayload.test.ts` | 断言改为「旧 `stream` 不得转发」 |
| `backend/api/agent_chat/upstream.py` | 两条 `final` 事件补顶层 `usage` |
| `backend/api/agent_chat/routes.py` | 配额读取改为顶层优先 + `rawData.usage` 兜底 |
| `backend/tests/test_agent_stream.py` | 新增 `FinalUsageTopLevelTests`（3 项） |
| `backend/tests/test_webhook_helpers.py` | 协程改名 + 同步包装用例（T14） |
| `Scripts/CheckUiConventions.py` | 注释状态机（T12） |
| `Scripts/ui-conventions-baseline.json` | 按修正后计数重定基线 |
| `frontend/src/domains/common/basemap/definitions/category-terrain.ts` | token 失效表现与处置路径标注（T13） |
| `Docs/Guide/CHANGELOG.md` · `Docs/TODO/bugfix-optimization-plan.md` | 第 13–17 条 / T12–T16 全部转 `[x]` |
| `Docs/LLM_record/26-12/2026-12-09/2026-12-09-v3725-legacy-debt-full-fix.md` | 本日志 |

## 九、遗留与风险

1. **T16 是计费行为变更**：修复后流式调用会按真实 token 扣费，长回复的额度消耗明显上升。若产品侧原意就是「流式一律 1 额度」，需回滚本项并改为在文档中写明——但那与非流式端点的语义不一致，属产品决策而非缺陷。
2. **T13 未根治**：token 仍会过期；处置路径中的「改自有后端代理」属独立 L2/L3（新增端点 + SSRF 白名单 + 限频 + 部署面），本批未做。
3. **T12 检测器已知取舍**：字符串字面量里的 `/*` / `<!--` / `//`（如 URL）按注释处理，代价是**漏判**而非误报；`bundledShaders.ts` 这类把 GLSL 源码塞进字符串的生成文件尤其如此（实测其单行内 `/* */` 成对闭合，不产生状态污染）。
4. **基线已按修正口径收紧**：若将来回滚检测器注释逻辑，基线需同步 `--update`，否则会误报回退。
5. **并发写入提醒**：本轮开工前检测到并行会话已完成并把全部改动 `git add`；本轮改动均为**追加/替换式**编辑，未与已暂存内容冲突，但请以 `git status` / `git diff` 复核最终暂存范围。
