# 2026-12-09 思考参数按上游方言修复（NVIDIA 400，已被原样透传取代）

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（内部迭代号 V3.7.25–V3.7.28）统一归并为唯一版本 **V3.7.25**。本日志记录曾被撤销的方言分流尝试，正文保留原始实施记录不改写，仅将交接块版本号口径收敛为 V3.7.25。最终方案见 [原样透传修复](./2026-12-09-extra-body-passthrough.md)。

- **日期与时间**：2026-12-09 13:45
- **任务等级**：L2

## 一、问题分析

**核心症状**：默认 AI 模式请求 NVIDIA NIM（`https://integrate.api.nvidia.com/v1` + `nvidia/nemotron-3.5-bolt-e4b`）返回 `HTTP 400: {"message":"Validation: Unsupported parameter(s): `enable_thinking`","type":"Bad Request","code":400}`。

**根本原因**：V3.7.26 为修复「百炼 OpenAI 兼容接口只认顶层 `enable_thinking`」，把 `_sanitize_extra_body` 改成**全局无条件**把 `chat_template_kwargs.enable_thinking` 提升为顶层字段。但思考开关形状按上游方言不同：

| 上游方言 | 请求体形状 | 备注 |
|---|---|---|
| NVIDIA NIM / Nemotron | `chat_template_kwargs: {"enable_thinking": true}` + `reasoning_budget: 16384` | NVIDIA 官方示例即管理员现有配置；顶层 `enable_thinking` 会被 NIM 严格校验拒绝（400） |
| 阿里云百炼 OpenAI 兼容 | 顶层 `enable_thinking: true` | 官方明确要求顶层传参（Python SDK 走 `extra_body`） |

管理员 `system_config.agent_extra_body` 实际存的是 NVIDIA 原生形状（`{"chat_template_kwargs":{"enable_thinking":true},"reasoning_budget":16384}`），全局提升后形状与 NIM 期望相反，触发 400。V3.7.26 之前的「全局丢弃」则是另一个极端，导致思考过程消失。

**受影响模块**：`backend/api/agent_chat/upstream.py`（流式/非流式两条 `_sanitize_extra_body` 调用点共用）、后端单测。前端流式 UI 与用户/管理员四态配置**不在本次修改范围**，保持原样。

**事实更正（用户质疑后复核）**：逐行比对 `V3.7.24 → V3.7.25` 的提交 diff 后确认，V3.7.25 **没有改动** `extra_body` 读取链路或 `_sanitize_extra_body`，因此「V3.7.25 导致思考消失、根因是默认 AI 没读管理员 extra_body」这个归因**不成立**。那是一个长期存在的代码缺口，但未必是用户当时症状的原因。V3.7.25 实际只改了流式模式策略、思考字段 SSOT 与非 SSE 降级。

## 二、候选方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| A 撤销 V3.7.26 归一化 | 恢复全局丢弃 `chat_template_kwargs` | ❌ 退回「思考过程消失」回归 |
| B 全局原样透传 | 不做任何形状转换 | ❌ 百炼 OpenAI 兼容接口会收到无效形状，且历史脏字段可能再次 400 |
| C 按上游方言自动探测 | 从 `base_url`/`model` 判定 NIM / 百炼 / 通用，分别归一化 | ✅ 采用：同时兼容两个上游，管理员配置无需手改 |

## 三、解决方案

1. 新增 `_detect_thinking_dialect(base_url, model)`：命中 `integrate.api.nvidia.com` / `build.nvidia.com` / `nvidia/` / `nemotron` → NIM；命中 `dashscope.aliyuncs.com` / `compatible-mode` → 百炼；其余 → 通用。
2. 重写 `_sanitize_extra_body(extra_body, base_url="", model="")`：
   - NIM：保留原生 `chat_template_kwargs`（含嵌套 `enable_thinking`）与 `reasoning_budget`；若用户显式写了顶层 `enable_thinking`，反向收敛为嵌套形状，避免 400；
   - 百炼：把嵌套 `enable_thinking` 提升为顶层并丢弃 `reasoning_budget`（百炼不认）；
   - 通用：原样透传 `chat_template_kwargs` / `enable_thinking` / `reasoning_budget`，仅丢弃历史明确的非法字段（`reasoning_budge` / `budget_tokens` / `thinking` / `output_config`）。
3. 两个上游调用点（非流式 `_call_upstream_chat`、流式 `_stream_upstream_chat_events`）把 `base_url` 与 `model` 传给清洗函数。

```mermaid
flowchart TD
    A[管理员 agent_extra_body] --> B[_sanitize_extra_body]
    C[base_url / model] --> D[_detect_thinking_dialect]
    D --> B
    B -->|NVIDIA NIM| E[保留嵌套 chat_template_kwargs + reasoning_budget]
    B -->|百炼兼容| F[提升顶层 enable_thinking]
    B -->|通用| G[原样透传显式配置]
    E --> H[上游 200 + reasoning_content]
    F --> H
    G --> H
```

## 四、修改内容

- 新增上游方言探测与方言化清洗逻辑（`upstream.py`）
- 非流式与流式调用点传入 `base_url` / `model`
- 重写思考参数单测覆盖三种方言（含 NIM 400 回归）
- 更新版本号 V3.7.27 与 CHANGELOG

## 五、修改原因

V3.7.26 的形状修复以偏概全，把「百炼方言」误当成所有 OpenAI 兼容上游的通用方言；本次按上游自动分流，既保留思考过程，又消除 NIM 400。

## 六、影响范围

默认 AI 模式、后端代理模式、个人 Key 模式的上游请求体形状（仅思考/推理相关字段）；流式模式 UI、用户/管理员四态配置、配额逻辑均不改。

## 七、测试方案

- **Agent 已执行**：`backend/.venv/Scripts/python.exe -m pytest tests/test_agent_stream.py -q` → 40 passed（3 subtests passed）；结构树 / 配置登记门禁；平台红线自查（结果见第十节）。另用本地已配置 NVIDIA Key 对三种请求体形状做最小化实测（仅输出状态码/思考字符数，不回显 Key）：`无思考参数` = 200 / 0 思考字符；`嵌套 chat_template_kwargs` = 200 / 454 思考字符；`顶层 enable_thinking` = 400 / 与用户报错一致。
- **端到端链路验证（已执行）**：直接调用真实路由函数 `agent_chat_default_proxy` 与 `agent_chat_default_proxy_stream`，拦截其发给上游的请求体：两条链路均为 `{"chat_template_kwargs":{"enable_thinking":true},"reasoning_budget":16384}`，顶层 `enable_thinking` 不存在（PASS）。再用真实 NVIDIA 上游跑完整 `_call_upstream_chat_with_key_candidates`：**HTTP 200，思考字符 680**，不再 400。
- **待用户操作**：重启/热重载后端加载新代码，在浏览器默认 AI 模式发一条需推理问题确认思考块。

## 八、变更文件清单

- `backend/api/agent_chat/upstream.py`：方言探测 + 方言化清洗 + 两个调用点传参
- `backend/tests/test_agent_stream.py`：方言化思考参数单测（含 NVIDIA 请求体端到端断言）
- `README.md` / `Docs/Guide/CHANGELOG.md`：V3.7.27
- `Docs/LLM_record/26-12/2026-12-09/2026-12-09-thinking-param-dialect-fix.md`：本次日志

## 九、遗留与风险

- 方言探测基于 `base_url`/`model` 字符串特征；若用户通过自建网关代理 NVIDIA 且模型名不含 `nvidia/`，会落入「通用」分支（原样透传管理员配置，NIM 原生形状仍可工作）。
- 百炼兼容分支不传 `reasoning_budget`；如需控制思考预算，需按百炼官方参数名另行配置。
- 沙盒已用本地配置的 NVIDIA Key 做最小化实机探测（见第七节），但完整聊天 UI 思考块渲染仍待用户在浏览器端验证。

## 十、交接块

- **本次版本**：V3.7.25（2026-12-09，按用户指令归并原内部迭代号 V3.7.27；方案已被原样透传取代）
- **任务等级**：L2
- **一句话结论**：按上游方言归一化思考参数，修复 NVIDIA NIM 顶层 `enable_thinking` 400，同时保留百炼兼容与用户/管理员流式配置。
- **门禁结果**：CheckStructureTree ✅ 793/793 · CheckConfigRegistry ✅ 全过 · 后端目标单测 ✅ 40 passed · 前端 typecheck ✅ 0 错 · 平台红线 ✅（仅 `maxRayDistance` 已知假阳性）· 生产基线 ✅
- **待用户操作**：实机验证默认 AI 模式思考块；自行 `git add -A` 与提交（Agent 未执行任何 git 写操作）
- **顺带发现**：全量后端套件 `219 passed, 1 failed`，失败项 `test_webhook_helpers.py::test_shutdown_webhook_watches_noop_when_idle` 因 pytest-asyncio 严格模式未装饰 async 测试，与本批无关，已记入 `Docs/TODO/bugfix-optimization-plan.md` 的 T14
