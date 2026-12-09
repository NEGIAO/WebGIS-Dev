# 2026-12-09 默认 AI 模式思考过程消失修复

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（内部迭代号 V3.7.25–V3.7.28）统一归并为唯一版本 **V3.7.25**。本日志正文保留原始实施记录不改写，仅将交接块版本号口径收敛为 V3.7.25，作为追溯链。

- **日期与时间**：2026-12-09 13:40
- **任务等级**：L2

## 一、问题分析

**核心症状**：用户报告"思考模型没了，全部没有思考过程展示"，明确限定在**默认 AI 模式**。

**根本原因（两层叠加）**：

1. **配置读取层缺失**：管理员把思考开关存在 `system_config.agent_extra_body`（百炼原生形状 `chat_template_kwargs:{"enable_thinking":true}`）。但默认 AI 模式的两个端点（`/chat/default-proxy` 与 `/chat/default-proxy/stream`）在取 `extra_body` 时恒用空常量 `DEFAULT_AGENT_EXTRA_BODY = {}`，**从不读取管理员配置**；对比后端代理通道用了 `runtime.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY`，所以只有默认 AI 模式受影响——这正是"只配了后端代理、漏了默认 AI"的语义。
2. **形状不兼容**：即便读到原生配置，`_sanitize_extra_body` 会把 `chat_template_kwargs` 整个丢弃（它在 `UNSUPPORTED_EXTRA_BODY_KEYS` 里），而百炼 OpenAI 兼容 `/chat/completions` 只认顶层 `enable_thinking`。两层叠加导致思考开关从未抵达上游。

**前端叠加因素**：`loadDefaultAIConfig` 只把管理员的 `base_url`/`model` 放进 `directConfig`，`extra_body` 为空对象；`llmCall` 又把这个空对象作为 `override_extra_body` 传给后端，后端看到"非 None"即采信，进一步坐实了空配置覆盖。

**受影响模块**：后端 `api/agent_chat/{db,routes,upstream}.py`、前端 `agentConfig/llmCall.ts`。UI 与流式模式四态配置**未受影响、不改动**。

## 二、候选方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| A 删除手动流式开关、恒 auto | 移除用户/管理员配置 UI，前端恒传 auto | ❌ 否决：用户明确要求保留 UI 与配置能力 |
| B 只改清洗函数 | 归一化 enable_thinking | ❌ 不足：默认 AI 模式根本读不到管理员 extra_body |
| C 补齐读取 + 归一化 + 空值不覆盖 | 三层全修 | ✅ 采用：保留全部配置能力，仅修复断链 |

## 三、解决方案

1. `db.py::_get_default_ai_config_sync` 增加读取 `CONFIG_KEY_EXTRA_BODY` 并解析为 dict 返回 `extra_body` 键；
2. `routes.py` 默认 AI 模式两个端点改为 `payload.override_extra_body if not None else (default_config.get("extra_body") or 默认空)`；
3. `upstream.py::_sanitize_extra_body` 把 `chat_template_kwargs.enable_thinking` 提升为顶层 `enable_thinking`（true/false 原样透传），其余不兼容键仍丢弃；
4. `llmCall.ts` 默认 AI 模式仅在 `dc.extra_body` 非空时透传，避免空对象覆盖管理员配置。

```mermaid
flowchart LR
    A[管理员配置 agent_extra_body] --> B[_get_default_ai_config_sync 读取 extra_body]
    B --> C[默认AI端点读 default_config.extra_body]
    D[前端 dc.extra_body 空对象] -.不覆盖.-> C
    C --> E[_sanitize_extra_body 归一化]
    E --> F[enable_thinking 顶层透传]
    F --> G[上游产出 reasoning_content]
    G --> H[前端思考块显示]
```

## 四、修改内容

- 默认 AI 配置读取管理员 `agent_extra_body`（db.py）
- 默认 AI 两个端点采用管理员 extra_body（routes.py）
- 思考开关形状归一化（upstream.py）
- 前端空 extra_body 不覆盖（llmCall.ts）
- 新增 4 条思考开关归一化单测

## 五、修改原因

修复默认 AI 模式思考过程消失的回归——配置链路在读取层断裂，非功能设计变更。

## 六、影响范围

默认 AI 模式的思考型模型（百炼 qwen3.x 系列）；后端代理通道与个人 Key 通道行为不变；流式模式四态配置与 UI 保持原样。

## 七、测试方案

- **Agent 已执行**：后端单测 34 项全绿；前端 typecheck 零报错；前端单测 31 项全绿；端到端断言"管理员思考开关→上游请求体"通过（`{}` → `{"enable_thinking": True}`）。
- **待用户实机验证**：默认 AI 模式发一条需推理的消息，确认思考块出现；切个人 Key 通道确认无回归；管理后台改思考开关后确认生效。

## 八、变更文件清单

- `backend/api/agent_chat/db.py`：默认 AI 配置读取 extra_body
- `backend/api/agent_chat/routes.py`：默认 AI 两端点采用管理员 extra_body
- `backend/api/agent_chat/upstream.py`：思考开关归一化
- `backend/tests/test_agent_stream.py`：+4 单测
- `frontend/src/domains/common/chat/composables/agentConfig/llmCall.ts`：空 extra_body 不覆盖

## 九、遗留与风险

- 上游百炼实测受免费额度耗尽（HTTP 403 Free quota exhausted）阻断，思考帧产出未实机验证，仅完成代码链路与归一化断言。
- `enable_thinking` 原样透传：若上游不接受该参数可能 400，但这是管理员显式配置的意图，属预期。

## 十、交接块

- **本次版本**：V3.7.25（2026-12-09，按用户指令归并原内部迭代号 V3.7.26）
- **任务等级**：L2
- **一句话结论**：修复默认 AI 模式漏读管理员思考开关（extra_body）导致思考过程消失的缺陷；保留全部流式模式 UI 与用户/管理员配置能力
- **改动文件**：见第八节（5 个）
- **日志路径**：`Docs/LLM_record/26-12/2026-12-09/2026-12-09-default-ai-thinking-switch-fix.md`
- **门禁结果**：CheckStructureTree ✅ 793/793 · CheckConfigRegistry ✅ 全过 · 后端单测 ✅ 34 · 前端 typecheck ✅ · 前端单测 ✅ 31 · 平台红线/生产基线 ✅ · UI 无新增硬编码色值/z-index ✅
- **待用户操作**：实机验证默认 AI 模式思考块；自行 git 提交
- **遗留与风险**：见第九节
