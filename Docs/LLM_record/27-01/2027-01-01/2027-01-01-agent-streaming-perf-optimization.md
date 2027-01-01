# 2027-01-01 Agent 对话全链路流式性能与体验优化

> 状态：已完成实现并通过本地自动化验证（未 push，未动 `vpn.negiao.cn`）

## 背景与根因

对比东京 `NEGIAO-JP`（`ai.negiao.cn/deepseek-chat/`）的流畅对话体验，排查 `WebGIS-Dev` 现有 Agent 链路定位到以下 5 组瓶颈：

1. **流式渲染重计算与布局抖动**：
   - `useMarkdownRenderer.ts` 与 `ChatMessageList.ts` 在流式吐字期间每帧（60fps）均因 `content` 增长导致 `streamingCache` 100% miss，全量重跑 `parseThinkAndAnswer → extractMathExpressions → normalizeEmphasisSpacing → marked.parse → highlightAuto → DOMPurify → DOMParser/KaTeX`；`msg.reasoning` 亦走全量渲染。
   - `ChatMessageList.ts` 中 `ResizeObserver` 回调同步调用 `performInstantScrollToBottom()`，同时 `scrollToBottom()` 在 `nextTick` 中再次读写 `scrollHeight`/`scrollTop`，造成每帧双重强同步重排。
   - `ensureThinkingTicker()` 在 `isLoading` 全程以 250ms 间隔轮询扫描 `messages`；`computeTurnMeta()` 在流式更新时反复 `.trim()` 整段正文。
2. **容器 Nginx SSE 零缓冲配置缺失**：
   - `deploy/nginx.conf` 全局开启 `gzip on; gzip_proxied any;`，但 SSE location（含 `/api/agent/chat/.*/stream`）未显式设置 `gzip off;`、`proxy_set_header Accept-Encoding "";`、`chunked_transfer_encoding on;`、`tcp_nodelay on;`、`X-Accel-Buffering: no`。
3. **多轮工具编排多余等待与假打字机延迟**：
   - `useChatOrchestrator.ts` 每次工具执行后均调用 `buildSettledMapContext()`（最长等待 2.6s 轮询动画空闲与 URL 同步），对只读/非相机变更工具完全不必要。
   - 工具后续轮次传入 `locationContext: ''`，导致后端重复触发位置解析。
   - 非流式回退保留 `createTypewriterRevealer()`（`setInterval(16ms)` 最多 ~1.5s 人工延迟）。
4. **个人自带 Key 模式仍绕行 HF Space 后端**：
   - 用户自定义 `api_key` + `base_url` 时仍经 HF Space 跨洋中转；实际上 `ai.negiao.cn/v1/*` 已支持 `OPTIONS 204` + `ACAO: *` + 零缓冲 SSE，适合改为「浏览器直连优先 + 跨域/网络失败自动回退 HF 代理」。
5. **缺少首字延迟（TTFT）与吐字速率可观测性**：
   - 流式事件与回合底栏均未记录/展示 `ttftMs` 与 `tok/s`，不便于实测定位慢在哪一段。

## 改造方案

1. **Nginx 与后端 SSE 零缓冲 + TTFT 埋点**：
   - `deploy/nginx.conf`：SSE location 补齐 `gzip off`、`proxy_set_header Accept-Encoding ""`、`chunked_transfer_encoding on`、`tcp_nodelay on`、去重 `proxy_hide_header X-Accel-Buffering` 与 `add_header X-Accel-Buffering "no" always`（并补齐安全头防止继承丢失）。
   - `backend/api/agent_chat/upstream_stream.py`：统计首个 `delta` / `reasoning` 的 `ttft_ms`，在 `final` 事件及结构化日志中透传 `ttft_ms`。
   - `backend/api/agent_chat/routes_chat.py`：日志中记录 `ttft_ms` 方便排查。
2. **前端分块缓存流式 Markdown + 单次滚动/计时收敛**：
   - `frontend/src/domains/common/utils/useMarkdownRenderer.ts`：
     - `renderAnswerHtml` / `renderThinkHtml` 增加可选 `{ streaming?: boolean }` 参数（向后兼容旧签名）。
     - 流式模式下：禁用 `highlightAuto` 与异步语言包加载（仅对已注册显式语言高亮）、按已完成块（空行分隔且不在未闭合 fenced code/math 内）拆分并缓存块级 HTML（仅重新解析增长中的尾块）、块内仍严格经 `DOMPurify` fail-closed 消毒；流结束后执行一次完整精排并入 `htmlCache`。
   - `frontend/src/domains/common/chat/components/ChatMessageList.ts` / `.vue`：
     - `ResizeObserver` 合入单个 `requestAnimationFrame`，消除每帧双重强同步布局。
     - `thinkingTicker` 仅在存在 `streamingState === 'thinking'` 消息时运行，无活跃思考时立即停止。
     - `computeTurnMeta` 避免在流式帧上对长文本做 `.trim()`；流式 `reasoning` 与 `content` 传入 `{ streaming: true }`。
     - 回合 `meta-pills` 新增首字耗时（`ttftMs`）与吐字速率（`tok/s`）展示。
3. **多轮工具编排提速与取消假打字机**：
   - `frontend/src/domains/common/chat/composables/useChatOrchestrator.ts`：
     - 仅在调用了会改变视角/相机/引擎/底图或导出前需稳定视图的工具时调用 `buildSettledMapContext()`；只读/非相机工具（`list_layers`、`get_layer_info`、`get_measure_result`、`get_map_state`、`get_weather`、`geocode`、`reverse_geocode`、`enable_compass` 等）直接走零等待 `buildMapContext()`。
     - 同一轮 `dispatchSend` 的工具后续轮次复用首轮已解析的 `locationContextText`。
     - 非流式回退直接写入全文，移除 `createTypewriterRevealer` 的 16ms 人工延迟（保留 `createTypewriterRevealer` 导出避免外部引用破坏）。
     - 在 `createStreamBindings` / `finalizeMessageMeta` 中采集 `ttftMs` 与 `tokensPerSec`。
4. **个人 Key 模式浏览器直连优先 + 自动回退**：
   - `frontend/src/domains/common/chat/composables/agentConfig/streamPolicy.ts`：新增本地持久化开关 `directBrowserRef`（默认 `true`），使用现有 `localStorage` 约定，不新增后端 env 键。
   - `frontend/src/api/backend/agent.ts`：新增 `directOpenAIChatStream` / `directOpenAIChat`（支持 `https:` 与本地回环地址校验、OpenAI SSE 增量/思考/tool_calls/usage 解析、超时与 AbortController）；严格仅在**尚未吐出任何 token 且发生网络/CORS 异常**时抛出可回退标记，由 `llmCall.ts` 自动回退 HF Space 代理（`401/403/400/429` 与用户中止绝不回退）。
   - `frontend/src/domains/common/chat/components/ChatConfigPanel.ts` / `.vue`：个人 Key 凭据区增加「浏览器直连优先」开关（使用项目 UI 规范 + 触控区适配）。
   - 同步补齐 `zh-CN` / `en-US` 文案键。

## 验收标准

- 不改动 `vpn.negiao.cn`，不执行 `git push`。
- 运行仓库一致性门禁脚本（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails`）。
- 运行 `frontend`: `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`（新增/覆盖流式分块渲染、非相机工具跳过稳态等待、TTFT 指标、个人 Key 直连与 CORS 回退单测）。
- 运行 `backend`: `uv run pytest -q`（新增/覆盖 `ttft_ms` 透传验证）。
- 回填本日志验证结果。

## 实际变更与验证结果

### 代码拆分与门禁对齐
- 按 `CheckArchGuardrails.py`（`TS>700` / `PY>850`）约束：
  - 将浏览器直连客户端拆为独立模块 `frontend/src/api/backend/agentDirect.ts`（并同步登记至 `Docs/Guide/frontend-structure.md`），由 `agent.ts` 再导出。
  - 将 `computeChatTurnMeta` 与 `ChatTurnMeta` 迁至 `frontend/src/domains/common/chat/composables/chatStreamHelpers.ts`。
  - 将 `_append_ttft_param` 抽至 `backend/api/agent_chat/routes_helpers.py` 并在 `routes.py` 导出。
- 移除 `ChatConfigPanel.vue` 开关伪元素下的多余 `z-index: 1`（`CheckUiConventions.py` 恢复 0 回退）。
- `llmCall.ts` 回退日志改用 `console.warn` 以通过 ESLint `no-console`（`--max-warnings=0`）。

### Automated Verified
- **后端 pytest**：`uv run pytest -q tests/test_agent_stream.py tests/test_agent_performance.py tests/test_agent_map_context.py tests/test_agent_config_zero_values.py` → **74 passed, 3 subtests passed**（含 `ttft_ms` 透传与 `deploy/nginx.conf` SSE 零缓冲断言）。
- **前端检查**：
  - `npm run typecheck` → **0 errors**
  - `npx eslint <changed files> --max-warnings=0` → **0 errors, 0 warnings**
  - `npx vitest run tests/agent-config/ tests/auth/agentStream401.test.ts tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts` → 原有 48/48 通过；修复新增用例 `localStorage` stub 后重跑 `agentStreamingPerf.test.ts` → **5 passed (5)**（合计 **53/53**）。
- **仓库一致性门禁（8/8 通过）**：`CheckStructureTree`（1122/1122）、`CheckDocumentation`（224/224, TODO 48/48）、`CheckConfigRegistry`、`CheckDomainDeps`（0）、`CheckVueParadigm`（94 组件）、`CheckUiConventions`（z-index=0, select=0, svg=12, hex=168/169）、`CheckVersionConsistency`（V3.7.66）、`CheckArchGuardrails`（TS>700=23/23, PY>850=2/2）。

### Needs Real-Device / Manual Verification
- 部署到 HF Space 后，实测默认 AI / 后端代理（`ai.negiao.cn`）对话气泡的 `首字`（TTFT）与 `tok/s` 指标以及长代码/公式回复帧率。
- 在个人 Key 模式下分别使用支持 CORS 的上游（如 `https://ai.negiao.cn/v1`）与不支持 CORS 的上游，确认直连命中与自动回退 HF Space 代理行为正常。
- 手机触屏实测 `ChatConfigPanel`「浏览器直连优先」开关 40px 触达区与切换反馈。
- 本次未改动 `vpn.negiao.cn`，亦未执行 `git push`。
