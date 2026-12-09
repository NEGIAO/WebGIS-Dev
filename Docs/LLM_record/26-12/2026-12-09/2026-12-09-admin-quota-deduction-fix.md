# 2026-12-09 管理员配额不扣减修复（admin 每日额度 9999）

- **日期与时间**：2026-12-09 14:55
- **任务等级**：L2

## 一、问题分析

**核心症状**：用户报告「今日 API 配额，admin 身份的配额一直不变」，要求 admin 也扣额度、每日默认额度 9999。

**根本原因（两处硬编码豁免）**：

1. **配额映射层**：`backend/api/auth/constants.py::get_role_daily_quota` 原对 `ROLE_ADMIN` 直接 `return None`，`limit=None` 语义即「无限制」——前端 `configState.ts` 的 `quotaText` 据此显示「管理员无限制」，`OverviewTab` 的 `quotaPercent` 据此判为无进度条。
2. **扣减层**：`backend/api/auth/quota.py::_consume_api_quota_sync` 原对 `ROLE_ADMIN` 提前返回 `allowed=True, limit=None, used=0`，**既不写 `api_usage_daily`、也不递增 `user_metrics.total_api_calls`**。因此 admin 的今日用量恒为 0、配额恒不变。
3. **隐藏的降级 bug（单测暴露）**：`get_role_daily_quota` 入口把已归一化的 role 再次 `normalize_role(role, None)`，而 `normalize_role` **仅以 username 判定 admin**（第 257 行），对传入的 `"admin"` 字符串不认、回落 registered。结果是即便改了 admin 分支，额度仍会被错配为注册用户的 1000——单测首次运行得到 `1000 != 9999` 即定位于此。所有调用点（`quota` / `api_management`）传入的均是已归一化结果，故改为直接使用、不做二次归一。

**为何"一直不变"**：两层豁免叠加——读取侧限额为 None、写入侧不落库，导致 admin 使用任何 API（含 Agent 对话、地图下载）都不产生配额记录。这与用户期望的「admin 也扣额度，只是额度更高（9999）」冲突。

**受影响模块**：

| 层 | 文件 | 改动点 |
|---|---|---|
| 后端配额映射 | `auth/constants.py` | 新增 `ADMIN_DAILY_API_QUOTA=9999`；admin 读 L2 `api_admin_daily_quota` |
| 后端扣减 | `auth/quota.py` | 移除 admin 提前返回，走正常扣减链路 |
| 后端管理接口 | `api/admin.py` | GET/POST 配额接口增 `admin_daily_quota` 字段 |
| 后端统计 | `api/api_management.py` | `_get_api_quota_summary_sync` 已调 `get_role_daily_quota(ROLE_ADMIN)`，自动生效（不改） |
| 前端 API | `api/backend/admin.ts` | `apiAdminUpdateApiQuota` 增第三参数 |
| 前端面板 | `ApiManagementPanel.ts/.vue` | admin 卡片展示、编辑草稿、保存载荷增 admin 项 |
| 测试 | `backend/tests/test_admin_quota.py` | 新增 admin 扣减/映射回归单测 |

**不改动的模块**：`get_user_quota_snapshot_sync`、`api_management._get_user_today_usage_sync`、`statistics` 配额快照——均通过 `get_role_daily_quota` / 直接读 `api_usage_daily`，映射改后自动生效。

## 二、候选方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| A 只改映射 | admin 限额设 9999，但扣减层仍豁免 | ❌ 不足：限额显示正确但仍不落库，配额"仍不变" |
| B 只改扣减 | 去掉扣减豁免，映射仍 None | ❌ 冲突：`limit=None` 时"封顶检查"跳过，实际无限量；且无法设定 9999 |
| C 两层同时改 + 管理可配 | 映射设 9999（可 L2 覆盖）+ 走正常扣减 + 管理面板可配 | ✅ 采用：症状根治，且 admin 额度可按需调整 |
| D 软编码固定常量不可配 | 仅硬编码 9999，不接 system_config | ❌ 否决：与游客/注册用户配额可配的既有能力不一致 |

## 三、解决方案

1. `constants.py` 新增 `ADMIN_DAILY_API_QUOTA = 9999`，`get_role_daily_quota` 对 admin 读 `system_config.api_admin_daily_quota`（无值则 9999，`max(1, ...)`）；同时去掉二次 `normalize_role(role, None)` 降级，直接采用已归一化入参。
2. `quota.py::_consume_api_quota_sync` 删除 admin 提前返回；保留 `ROLE_ADMIN` import 不再需要则清理。
3. `api/admin.py`：`UpdateApiQuotaRequest` 增 `admin_daily_quota: int = Field(..., ge=1, le=100000)`；GET 读 `api_admin_daily_quota`（默认 9999）；POST 写回并在消息中体现 admin。
4. 前端 `admin.ts`：`apiAdminUpdateApiQuota(guest, registered, admin)` 传第三参；`ApiManagementPanel.ts/.vue` 增 admin 展示/编辑/校验/保存。
5. 单测覆盖：admin 限额回落 9999、L2 覆盖生效、admin 扣减落库且超限封顶。

```mermaid
flowchart LR
    A[admin 身份请求 API] --> B[require_api_access_or_guest]
    B --> C[_consume_api_quota_sync]
    C --> D[get_role_daily_quota admin]
    D --> E[system_config api_admin_daily_quota]
    E -->|无值| F[fallback 9999]
    C --> G[UPSERT api_usage_daily]
    G --> H[今日用量上涨 / 超限封顶 9999]
    I[管理面板 admin 限额输入] --> J[POST /config/api-quota]
    J --> E
```

## 四、修改内容

- 后端：constants / quota / admin.py 三处 + 新增单测文件。
- 前端：api/backend/admin.ts、ApiManagementPanel.ts / .vue。

## 五、修改原因

修复管理员配额恒为 0/无限制、不扣额度的缺陷，满足用户「admin 也扣额度、每日 9999」的明确诉求，并保持管理面板可调。

## 六、影响范围

- 统一 API 配额池（API 调用 / Agent 对话 / 地图下载）对 admin 开始生效。
- 用户中心「今日 API 配额」卡片、管理后台「API 配额设置」面板。
- admin 超过 9999 后，其调用的普通 API 端点将按既有 429 逻辑拦截；管理端点（require_admin，不消耗配额）不受影响。

## 七、性能指标

未实测（本项为配额语义修正，不涉及热路径算法；扣减仍为单条 SQL 原子递增，与修改前同一条语句）。

## 八、测试方案

**Agent 已执行**：

- 后端新增 `tests/test_admin_quota.py` 共 5 项（默认 9999 / L2 覆盖 / 不被二次降级 / 扣减落库 / 超限封顶）——全绿；首次运行暴露二次 normalize 降级 bug 并已修复。
- 后端全量单测 `unittest discover`：**182 passed / 0 failed**。
- `CheckStructureTree.py` 793/793 · `CheckConfigRegistry.py` B1–B4/F1–F3 全过 · `CheckUiConventions.py` 四项全部持平基线。
- 前端 `vue-tsc --noEmit` 0 错误。
- 沙盒无 pytest，改用项目 `.venv` 的 `unittest` 运行（测试基于 unittest）。

**待用户实机验证**：

1. 管理后台 API 配额面板应出现「管理员 9999 次」，且可修改保存。
2. admin 登录后调用若干 API，用户中心「今日 API 配额」应从 0 上涨、限额显示 9999。
3. 个人中心对话状态栏对 admin 不再显示「管理员无限制」，改为实际 `used/9999`。

## 九、变更文件清单

| 路径 | 说明 |
|---|---|
| `backend/api/auth/constants.py` | admin 默认配额 9999 + L2 读取 |
| `backend/api/auth/quota.py` | 移除 admin 扣减豁免 |
| `backend/api/admin.py` | 配额管理接口增 admin 字段 |
| `backend/tests/test_admin_quota.py` | 新增回归单测 |
| `frontend/src/api/backend/admin.ts` | API 签名增 admin 参数 |
| `frontend/src/domains/common/user/components/ApiManagementPanel.ts` | admin 配额状态与保存 |
| `frontend/src/domains/common/user/components/ApiManagementPanel.vue` | admin 卡片展示与编辑输入 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本号 V3.7.27 与条目 |

## 十、遗留与风险

- **配置 key 登记**：`api_admin_daily_quota` 为 L2 `system_config` 运行时 key，与 `api_guest_daily_quota` / `api_registered_daily_quota` 同类，不属于 env 配置，无需进 `.env.example` / `catalog.py`；`CheckConfigRegistry` 不覆盖此类 key。
- **admin 超限语义**：admin 用尽 9999 后受 429 拦截（与普通用户一致）；若需 admin 免拦截，可将额度设很大但不等于豁免，此为设计取舍。
- **工作区已有他人改动**：开工时 `git status` 存在多个非本任务文件改动（backend/app.py、多个前端文件），全程未触碰。

## 十一、交接块

- **本次版本**：V3.7.27（2026-12-09）
- **任务等级**：L2
- **一句话结论**：移除管理员配额双重豁免，admin 按每日 9999（管理可配）正常扣减并在今日配额面板显示。
- **改动文件**：见第八节。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-09/2026-12-09-admin-quota-deduction-fix.md`
- **门禁结果**：CheckStructureTree ✅（793/793）· CheckConfigRegistry ✅（B1–B4 / F1–F3）· CheckUiConventions ✅（四项持平基线）· 后端全量单测 ✅（182 passed）· 新增 admin 配额单测 ✅（5 passed）· vue-tsc ✅（0 错误）· 红线：本次仅改 auth/api 配额逻辑，未触碰 backend/deploy 平台红线相关代码。
- **待用户操作**：实机验证第 1–3 步；后端需重启/热重载加载新代码。
- **遗留与风险**：见第九节。
- **下一步建议**：若需 admin 额度跨环境同步，评估纳入部署基线配置（独立任务）。
