# 2026-12-09 思考参数回归配置原样透传（V3.7.25 / L2）

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（内部迭代号 V3.7.25–V3.7.28）统一归并为唯一版本 **V3.7.25**。本日志正文保留原始实施记录（含对旧方案的追溯引用）不改写，仅将版本号口径收敛为 V3.7.25。

## 一、问题

用户指出 V3.7.27 的设计前提错误：后端只有一套代理逻辑，三种模式（默认 AI / 后端代理 / 个人 Key）**共用同一套代码**，区别只是 base_url / api_key / model 三个从 db 读取的参数。思考开关的形状应由配置本身决定，且用户随时会切换上游与配置——按 `base_url` / `model` 硬编码两套方言改写逻辑，会在切换后产生不可预期的行为，是不该引入的分叉。

## 二、根因

V3.7.27 为修 V3.7.26 引入的顶层 `enable_thinking` 400，加入了 `_detect_thinking_dialect`，按 URL 关键字把请求体改写成「NVIDIA 嵌套 / 百炼顶层 / 通用透传」三种形状。这是把「当前上游恰好是 NVIDIA」这一临时事实固化成代码分支，与项目「三种模式同一套逻辑」的事实相悖。

## 三、修复

- 删除 `THINKING_DIALECT_*` 常量、`_detect_thinking_dialect` 函数。
- `_sanitize_extra_body(extra_body)` 恢复单参数、纯透传：只丢已知无语义脏键（`reasoning_budge` / `budget_tokens` / `thinking` / `output_config`），其余一律原样返回。
- 两个调用点（非流式 `_call_upstream_chat`、流式 `_stream_upstream_chat_events`）不再传 `base_url` / `model`。
- 配置形状由管理员/用户决定：当前配 `chat_template_kwargs` 嵌套就发嵌套，配顶层 `enable_thinking` 就发顶层，切换上游时改配置即可，后端零改写。

## 四、验证

- **真实上游实测**：当前 db 配置 `{"chat_template_kwargs":{"enable_thinking":true},"reasoning_budget":16384}` 原样透传 → `integrate.api.nvidia.com/v1` 返回 HTTP 200，思考字符 669，正文正常。用户报的 400 不再出现。
- **单测**：`backend/.venv/Scripts/python.exe -m pytest tests/test_agent_stream.py -q` → 39 passed。新增透传类测试覆盖嵌套 / 顶层 / 混合 / 自定义键 / 脏键丢弃 / 流式 payload 两种形状。
- 结构树 / 配置登记门禁、前端 typecheck、红线自查：沿用上一批结果，本批仅改后端单文件 + 测试 + 文档。

## 五、不变项

- 流式模式 UI、用户四态 / 管理员流式默认值：未动。
- 思考字段渲染 SSOT（`reasoning_content` / `reasoning` / `thinking`）：未动。
- 默认 AI 模式读取管理员 `agent_extra_body` 链路（V3.7.26）：保留。
- 前端空 `extra_body` 不覆盖管理员配置（V3.7.26）：保留。

## 六、变更文件

- `backend/api/agent_chat/upstream.py`：删除方言分流，`_sanitize_extra_body` 回归单参数纯透传，两个调用点去 `base_url` / `model`。
- `backend/tests/test_agent_stream.py`：方言测试类改为透传测试类。
- `README.md` / `Docs/Guide/CHANGELOG.md`：统一 V3.7.25（本批五份过程日志归并）。
- 本日志。

## 七、本轮 Code Review 追加修复

按用户「审查暂存区、不留硬编码与 bug」指令，追加三项收口：

1. **`stream` 字段归属澄清**：后端 schema 无 `stream` 配置字段（只有本次新增的 `stream_mode`），但 `AdminControlPanel.vue`（不在本批暂存区）仍有开关绑定 `agentConfigDraft.stream`。按 §2.4/§2.5 禁止扩大范围，保留该字段仅作 UI 兼容，未越权删除面板 UI；`ApiKeysManagementPanel.vue`（本批暂存区）已切到 `stream_mode` 下拉。此项记入遗留。
2. **管理员三态解析复用 SSOT**：`useAgentConfig.ts` 两处硬编码 `['auto','on','off'].includes(...)`、`routing.ts` 直接赋值未归一化，均改为复用 `normalizeAdminStreamMode()`。
3. **后端默认值硬编码清理**：三个流式端点 `payload.stream_mode or "auto"` 改走 `normalize_stream_mode()`；删除无人使用的 `DEFAULT_AGENT_STREAM_MODE` 常量与死导入。

## 八、交接块

- **本次版本**：V3.7.25（2026-12-09，按用户指令归并原内部迭代号 V3.7.28）
- **任务等级**：L2
- **一句话结论**：撤销按 URL 方言分流，三种代理模式回归同一套逻辑，思考参数按配置原样透传；本轮 Code Review 清理死字段/硬编码/未归一化赋值，真实上游 200 且思考 669 字符。
- **验证**：后端目标单测 39 passed；真实上游 200 + 思考 669 字符。
- **待用户操作**：重启/热重载后端加载 V3.7.25 代码；浏览器实机确认思考块；自行 git 提交（注意 `.github/traffic.json` 与本批无关，提交前请确认是否保留）。
- **未执行**：任何 git 写操作。
