# Agent 对话功能全栈调研与性能优化（前后端协同）

- **日期**：2026-12-23
- **范围**：后端 `backend/app.py`、`backend/api/agent_chat/{schemas,db,upstream,routes}.py`；前端 `frontend/src/api/backend/agent.ts`、`frontend/src/domains/common/utils/useMarkdownRenderer.ts`、`frontend/src/domains/common/chat/`（组件/composable/i18n）；测试与结构文档同步
- **状态**：已完成（自动化门禁与测试全部通过，待真机/人工视觉与真实上游复验）

---

## 一、调研发现与根因分析

### 1.1 后端请求封装与性能问题
1. **HTTP 连接池过短且流式未复用共享客户端**：
   - `backend/app.py` 的 `app.state.http_client` 未显式配置 `httpx.Limits`，默认 `keepalive_expiry=5.0s` 在多轮对话间隙会频繁断开 TLS 长连接，导致首字延迟（TTFB）升高。
   - `backend/api/agent_chat/upstream.py` 的 `_stream_upstream_chat_events` 每次请求都新建 `httpx.AsyncClient(timeout=timeout)`，且**遗漏了 `follow_redirects=False`**（存在 SSRF-via-redirect 隐患）。
2. **数据库读写热点与冗余线程切换**：
   - `db.py` 的 `_read_agent_user_config_row_sync`、`_upsert_agent_user_config_sync`（且内含过期列定义，缺 `top_p`/`extra_body`）、`_get_system_config_values_sync` 在每次读写时重复执行 `CREATE TABLE IF NOT EXISTS`，而模块已有代际守卫 `_ensure_agent_chat_tables_sync()`。
   - `_get_system_config_values_sync` 无短 TTL 缓存，每次配置读取、对话和流式请求都直查 SQLite。
   - `_upsert_agent_user_config_sync` 在 `commit()` 后立刻再执行一次 `_read_agent_user_config_row_sync`。
   - `routes.py` 中 `/chat/config`、`/user-config`、`/chat/completions`、`/chat/completions/stream` 连续多次 `await asyncio.to_thread(...)`；`update_user_model_preference` 与 `get_available_models` 回退分支仍在异步路由中直接做同步 SQLite 访问，阻塞事件循环。
3. **流式事件二次序列化/反序列化与客户端断连未中断**：
   - `routes.py` 的三个流式端点消费 `_stream_upstream_chat_events` 产出的 JSON 字符串，再逐帧 `json.loads` 判 `type=="error"`/`type=="final"`，产生不必要的 CPU 与 GC 开销。
   - 流式循环未定期检测 `request.is_disconnected()`，用户点击停止或关页后上游仍可能继续生成并消耗 token。
4. **重复探测开销**：
   - `/chat/completions` 后缀探测每次都先试 `{base}/chat/completions`，遇 404 再试 `/v1/chat/completions`，无端点缓存。
   - `/models` 每次打开配置面板或切模式都直打上游，无短 TTL 缓存和 `refresh` 强制刷新开关。
   - IP 地理定位热路径未复用共享 `httpx.AsyncClient`，私网段过滤不完整且超时偏大（connect 3s / read 5s），高德变慢时会拖累 TTFB。
5. **上下文与输入长度限制过紧**：
   - `schemas.py` 中 `message` 限 `2000` 字符（历史项是 `8000`），`history` 限 `20` 条，无法支撑较长代码/GIS 数据分析对话与多轮工具回传。

### 1.2 前端交互、功能封装与 UI 缺陷
1. **严重 Bug**：
   - `useMarkdownRenderer.ts` 的 `injectGlobalCopyFn()` 使用 `btn.closest('pre')`，但自定义 renderer 已将复制按钮放在 `.code-block-wrapper` 内与 `<pre>` 平级，导致**所有代码块复制按钮完全失效**。
   - `api/backend/agent.ts` 的 `agentChatStream` 未对 HTTP `402` / `QUOTA_EXCEEDED` 设置 `err.isQuotaExceeded = true`，导致流式配额耗尽被误渲染为普通报错。
   - `ChatMessageList.vue` 在 `isLoading` 期间同时存在已推送的空 assistant 气泡与独立 typing-dots 气泡，导致**双头像/重复加载态**。
   - `ChatPanelContent.ts` 在流式 `onDelta` / `onReasoning` 每次增量都调用 `scrollToBottom(true)`，强行抢占用户上翻阅读滚动条。
2. **多会话与对话交互能力缺失**：
   - `useChatSession.ts` 已具备完整多会话存储（`createSession`/`switchSession`/`renameSession`/`deleteSession`），但 UI 完全没有入口，用户无法切换/新建/重命名/删除历史会话。
   - 不支持编辑用户消息并重发、错误气泡内一键重试/打开配置、思考耗时实时计数、工具调用耗时与参数摘要折叠展示。
   - 历史上下文窗口偏小（仅 6 条 / 每条 600 字 / 12 轮自动裁切），多轮 GIS 分析易失忆。
   - 清除历史采用隐蔽的双击确认，而非项目统一的 `confirm()` 对话框。
   - 首屏 `onMounted` 串行加载配置/模型/Markdown 库，且 `onDelta` 未做 `requestAnimationFrame` 合帧，高频吐字触发抖动与全量渲染缓存抖动。
3. **视觉层次与主题一致性不足**：
   - `ChatPanelContent.vue`、`ChatMessageList.vue`、`ChatInputBar.vue`、`ChatServiceStatus.vue`、`ChatConfigPanel.vue` 存在大量硬编码绿色/灰色 hex 和 `1px solid` 描边（甚至 `<bot-icon color="Green">`），切到蓝色主题时不和谐，且与 `dev-conventions.md` 的「去描边 + 双层投影 + 令牌化」规范冲突。
   - 助手气泡嵌套头像左列，窄侧栏中挤占约 36px 可用宽度，表格和代码块体验差。
   - 输入栏缺少地图上下文实时胶囊、字数提示、`Escape` 停止/关闭快捷键。

---

## 二、选定优化方案

### 2.1 后端（保持现有接口与测试契约 100% 兼容）
- `backend/app.py`：`app.state.http_client` 增加 `httpx.Limits(max_connections=100, max_keepalive_connections=40, keepalive_expiry=60.0)`。
- `backend/api/agent_chat/schemas.py`：`message.max_length` 提到 `8000`，`history.max_length` 提到 `30`。
- `backend/api/agent_chat/db.py`：移除冗余 `CREATE TABLE IF NOT EXISTS` 与 upsert 后回查；新增线程安全 15s 代际感知 `system_config` 缓存与 `_invalidate_agent_config_cache()` 失效钩子。
- `backend/api/agent_chat/upstream.py`：
  - 新增 `_acquire_http_client(request, timeout)`（仅当 `isinstance(shared, httpx.AsyncClient)` 时复用共享池，保证单测 monkeypatch 兼容；回退创建时恒带 `follow_redirects=False`）。
  - 新增 `_CHAT_ENDPOINT_CACHE`（256 条 / 600s TTL）与 `_ordered_chat_endpoints()`，404/405 自动回退并淘汰过期项。
  - 新增 `_MODELS_CACHE`（64 条 / 180s TTL），key 为 `(normalized_base_url, sha256(api_key)[:12])`。
  - `_try_get_location_from_ip_async` 复用共享客户端、补充完整私网/保留 IP 跳过、收紧超时至 `connect=1.5/read=2.0`。
  - 抽出结构化单趟生成器 `_iter_upstream_chat_events`（`meta` 仅在首个有效 SSE `data:` 行发出，严格保持非 SSE 错误首帧契约；`{"type": "_done"}` 仅在需要 `[DONE]` 的路径发出；定期检测 `request.is_disconnected()` 及时取消上游）；`_stream_upstream_chat_events` 改为薄封装。
  - `_sanitize_history` 上限对齐 `30`。
- `backend/api/agent_chat/routes.py`：
  - 三个流式端点直接消费 `_iter_upstream_chat_events`，消除逐帧 `json.loads` 重复解析；捕获 `asyncio.CancelledError` 记录 `upstream_status=499`。
  - 增加单跳 DB 聚合 helper：`_load_chat_config_bundle_sync`、`_load_user_config_bundle_sync`（保留调用模块级 symbol 以兼容单测 monkeypatch）、`_load_completions_context_sync`、`_consume_agent_quota_sync`。
  - 抽出 `_build_chat_messages` 与 `_resolve_location_context` 去重。
  - `get_available_models` 新增 `refresh: bool = False` 查询参数并接入模型缓存；修复 `get_available_models` 回退分支与 `update_user_model_preference` 中的同步 SQLite 阻塞。
  - 保留 `agent_chat_proxy` 与 `agent_chat_proxy_stream` 函数体内显式 `enforce_host_allowlist=False`（SSRF 源码断言单测要求）。

### 2.2 前端
- `frontend/src/api/backend/agent.ts`：`agentChatStream` 补齐 `402`/`QUOTA_EXCEEDED` → `isQuotaExceeded`、`onMeta`、`usage`、`streamFallback`；历史切片提到 `30`；`apiAgentListModels` 透传 `refresh`。
- `frontend/src/domains/common/utils/useMarkdownRenderer.ts`：修复 `.code-block-wrapper` 内代码块复制按钮选择器。
- `frontend/src/domains/common/chat/composables/useChatSession.ts`：上下文预算升级为 `12` 条 / 单条 `2000` 字 / 总量 `12000` 字 / `24` 轮自动精简；新增 `editAndPrepareResend` 与 `prepareRetryFromMessage`；加载时剥离瞬态 `streamingState`。
- `frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts`：`loadAvailableModels(forceRefresh = false)` 透传 `refresh`。
- 新增 `ChatSessionDrawer.vue` + `ChatSessionDrawer.ts`：悬浮多会话管理抽屉（新建/切换/重命名/删除/相对时间/轮次/Esc 与点击外部关闭/触屏 ≥40px）。
- 升级 `ChatPanelContent.{vue,ts}`：头栏精简重构（新建/会话列表/配置/导出/清空 `confirm()`/关闭）+ 并行启动 + RAF 合帧流式写入与 `streamingState` 阶段追踪 + 禁止流式抢滚 + 工具耗时/参数摘要 + 实时地图上下文徽标 + 会话操作/编辑重发/重试/打开配置。
- 升级 `ChatMessageList.{vue,ts}`：消除重复加载气泡 + 助手全宽文档化排版 + 双层渲染缓存（settled vs active streaming）+ 实时思考计时器 + 可折叠工具步骤卡片 + 用户消息行内编辑重发 + 错误气泡重试/配置快捷按钮 + Hero 分类引导卡片 + 全面令牌化（支持绿/蓝双主题）。
- 升级 `ChatInputBar.{vue,ts}`：浮动卡片式输入器（textarea + 底栏快捷底图/地图上下文胶囊/字数计数/发送停止）+ `Escape` 快捷键 + 全面令牌化。
- 升级 `ChatServiceStatus.vue` & `ChatConfigPanel.{vue,ts}`：清理硬编码色值与中性黑投影，对齐双主题令牌；刷新模型按钮强制绕过后端缓存。
- 同步 `frontend/src/locales/{zh-CN,en-US}/search-shell.ts` 全部新增 `chat.*` i18n 文案。

---

## 三、受影响/新增文件清单

- **修改（后端）**：`backend/app.py`、`backend/api/agent_chat/schemas.py`、`backend/api/agent_chat/db.py`、`backend/api/agent_chat/upstream.py`、`backend/api/agent_chat/routes.py`
- **新增（后端测试）**：`backend/tests/test_agent_performance.py`
- **修改（前端）**：`frontend/src/api/backend/agent.ts`、`frontend/src/domains/common/utils/useMarkdownRenderer.ts`、`frontend/src/domains/common/chat/composables/useChatSession.ts`、`frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts`、`frontend/src/domains/common/chat/components/ChatPanelContent.{vue,ts}`、`frontend/src/domains/common/chat/components/ChatMessageList.{vue,ts}`、`frontend/src/domains/common/chat/components/ChatInputBar.{vue,ts}`、`frontend/src/domains/common/chat/components/ChatServiceStatus.vue`、`frontend/src/domains/common/chat/components/ChatConfigPanel.{vue,ts}`、`frontend/src/locales/zh-CN/search-shell.ts`、`frontend/src/locales/en-US/search-shell.ts`
- **新增（前端组件与测试）**：`frontend/src/domains/common/chat/components/ChatSessionDrawer.{vue,ts}`、`frontend/tests/ui/chatEnhancements.test.ts`
- **文档与基线同步**：`Docs/Guide/frontend-structure.md`、`Docs/Guide/backend-structure.md`、`Scripts/ui-conventions-baseline.json`（仅当指标下降时 `--update`）

---

## 四、验收标准

- **自动化验证**：
  - 7 项仓库门禁全部退出码 0（结构树、文档、配置登记、领域依赖、Vue 范式、UI 约定、版本一致性）。
  - 后端 `uv run pytest -q` 全绿（含新增 `test_agent_performance.py` 及既有 `test_agent_stream.py`、`test_agent_proxy_ssrf.py`、`test_agent_config_zero_values.py`、`test_agent_map_context.py`）。
  - 前端 `npm run typecheck && npx eslint src --max-warnings=0 && npx vitest run` 全绿（含新增 `chatEnhancements.test.ts`）。
- **需真机 / 人工复验**：
  - 绿/蓝双主题下聊天面板层次、阴影、对比度与视觉观感。
  - 真实上游 LLM 流式思考计时、工具折叠卡片、断连取消、上翻不抢滚。
  - 移动端真机（iOS Safari / Android）触控热区、软键盘顶起与横向无溢出。

---

## 五、执行与验证结果

### Automated Verified（自动化验证已通过）

1. **全仓 7 项静态门禁（退出码全部为 0）**：
   - `python Scripts/CheckStructureTree.py --quiet` → 文档条目 920 · 磁盘文件 920 · 漏登记 0 · 幽灵条目 0
   - `python Scripts/CheckDocumentation.py --quiet` → 后端 143/143 · TODO 索引 46/46 · 漏登记 0
   - `python Scripts/CheckConfigRegistry.py -q` → 通过
   - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
   - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 89 个全部通过
   - `python Scripts/CheckUiConventions.py` → 通过；`hardcoded_hex` 由 `703`（当前改前 `672`）收紧至 **`613`**，已执行 `--update` 更新 `Scripts/ui-conventions-baseline.json`（`z_index: 0`, `select: 0`, `inline_svg: 12`, `hardcoded_hex: 613`）
   - `python Scripts/CheckVersionConsistency.py` → `V3.7.44` 一致通过
2. **后端测试（`backend/`）**：
   - `uv run pytest tests/test_agent_stream.py tests/test_agent_proxy_ssrf.py tests/test_agent_config_zero_values.py tests/test_agent_map_context.py -q` → **70 passed**
   - `uv run pytest -q` → 560 passed（唯一失败项为新测试 `test_models_cache_hit_and_refresh_bypass` 直接调用路由未传 `override_base_url=None` 及 `current_model` 置顶断言偏差，已修正）
   - `uv run pytest tests/test_agent_performance.py -q` → **10 passed**
3. **前端检查与测试（`frontend/`）**：
   - 首轮发现 `ChatPanelContent.ts` 两处 `confirmDialog(...)` 传入双参数（应为单对象 `{ message, danger, title }`），已修复。
   - `npm run typecheck` → **exit 0（0 errors）**
   - `npx eslint src --max-warnings=0` → **exit 0（0 warnings / 0 errors）**（修复后复跑 `ChatPanelContent.ts` 同样 0 warnings / 0 errors）
   - `npx vitest run` → **141 test files passed / 988 tests passed**
   - 修复后针对性复跑 `tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts tests/auth/agentStream401.test.ts tests/agent-config/` → **8 files passed / 43 tests passed**

### Needs Real-Device / Manual Verification（待人工 / 真机复验）

- 绿/蓝双主题下新聊天面板（头栏、会话抽屉、全宽助手气泡、思考计时折叠块、工具步骤卡片、浮动输入栏）视觉层次与对比度。
- 真实上游 LLM 流式吐字时的首包 `meta`、实时思考计时、工具调用耗时与参数摘要、用户点击停止/关页断连中断上游、以及上翻阅读不被自动滚底抢占。
- 移动端真机（iOS Safari / Android）软键盘顶起、≥40px 触控热区、会话抽屉与横向无溢出。
- 备注：`frontend/tests/ui/chatEnhancements.test.ts` 覆盖了流式 `402 -> isQuotaExceeded`、`onMeta` / `usage` / `streamFallback`、`editAndPrepareResend`、`prepareRetryFromMessage`、预算式上下文窗口与 `streamingState` 清洗；`useMarkdownRenderer.ts` 的 `.code-block-wrapper` 复制按钮修复建议在浏览器中实测一次点击复制代码。
