# 2026-12-05 修复 Hugging Face OAuth 头像 URL 未补全缺陷

- 日期与时间：2026-12-05 09:45
- 任务等级：L2
- 目标版本：V3.7.23（本批归并后保留该编号；同批另三项改动原计划占用 V3.7.24 / V3.7.25，提交前统一归并）

> **版本归并说明**：本日志所属改动与同批天地图 MVT 主题族、管理页签滚动行为、登录页开发提示一并归并为唯一版本 **V3.7.23**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写。

## 问题分析

### 核心症状

用户表 `users` 中一条 Hugging Face OAuth 自动注册记录：

```json
{
  "id": 88,
  "username": "malkox_ff9c45",
  "password_hash": "oauth-disabled:huggingface:6ad92f78c36fa38c30ded447",
  "email_verified": 1,
  "avatar_url": "/avatars/9c8ca648e033ba0767dfc7b1be287aaf.svg"
}
```

`avatar_url` 存的是相对路径 `/avatars/...`，前端两处消费点均只接受 `^https?://` 开头的绝对 URL：

- `frontend/src/domains/common/user/components/FloatingAccountPanel.ts:164` — `oauthAvatarUrl` computed 返回空串
- `frontend/src/domains/common/user/components/tabs/PreferencesTab.ts:301` — `hasThirdPartyAvatar` 判定为 false

结果：第三方头像始终不显示，回退到 `avatar_index=0` 的预设头像。

补充：`password_hash` 的 `oauth-disabled:*` 标记、`email_verified=1`、`username` 随机后缀均经代码核实为设计行为，非缺陷。

### 根本原因

1. **上游事实**：HF `whoami-v2` 的 `avatarUrl` 字段返回**相对路径**。证据：
   - `@huggingface/hub@2.17.9` 官方测试 `who-am-i.spec.ts` 期望值即为 `avatarUrl: "/avatars/934b830e9fdaa879487852f79eef7165.svg"`
   - 官方 SDK 用户侧存在 `absolutiseAvatarUrl()` 补全函数（HF Spaces TypeDef `useHfProfile.ts`），注释明确「whoami payload sometimes returns a path-relative URL and sometimes an absolute one」
2. **后端缺口**：`backend/api/auth/oauth.py:398` 的 `_normalize_huggingface_profile` 用 `str(data.get("avatarUrl") or "").strip()` 原样落库，未做绝对 URL 归一化。Google（`:275` picture）与 GitHub（`:357` avatar_url）返回绝对 URL，故无此问题。
3. **前端防线**：`^https?://` 白名单本身合理（防 `javascript:` 等伪协议注入），不能为了兼容相对路径而放宽。
4. **存量数据**：id=88 这类已落库的相对路径不会因代码修复而自动变更，需要迁移或读取时兜底。

### 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| 认证 · OAuth profile 归一化 | `backend/api/auth/oauth.py` | HF avatarUrl 原样落库 |
| 认证 · 输出边界 | `backend/api/auth/routes.py` | `_public_user_payload` 直接透传 `avatar_url` |
| 前端 · 用户面板 | `FloatingAccountPanel.ts` / `PreferencesTab.ts` | 相对路径判空 → 头像不显示 |
| 数据库 · 存量用户 | `users` / `oauth_accounts` 表 | 已落库的相对路径记录 |

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 前端放宽白名单 | 让 `/avatars/...` 直接作为 img src | 改动小 | 相对路径会被解析到本站域名（GitHub Pages / HF Space），必然 404；且放弃协议白名单 | 否决 |
| B. 前端按 provider 硬拼域名 | 前端检测 `/avatars/` 补 `https://huggingface.co` | 存量即时生效 | 前端无 provider 信息；硬编码第三方域名违反 SSOT；Google/GitHub 同类问题无法复用 | 否决 |
| C. 后端归一化（写入 + 读取兜底） | 写入时补全绝对 URL；输出层对存量相对路径兜底补全 | 单一事实来源在后端；前端无需改动；存量与新数据同时覆盖 | 需改 2–3 个后端文件 | **采纳** |

### 选定方案

**写入层**：在 `backend/api/auth/constants.py` 新增纯工具函数 `_normalize_avatar_url(raw, base_url)`：

- 空值 → `""`
- `//host/...` 协议相对 → `https://` 拼接
- `/path` 相对路径 → `base_url` 拼接（未提供 base 时返回 `""`，不允许裸相对路径外泄）
- 已含 `http(s)://` → 原样保留（大小写不敏感）
- 其它协议（`javascript:` / `data:` 等）→ `""`，维持前端防线不降级

`_normalize_huggingface_profile` 调用时传入 `base_url`，该 base 由 `HUGGINGFACE_OAUTH_PROFILE_URL`（已登记配置 key，L1 非密）取 `urlsplit` 的 `scheme://netloc` 推导，避免新增配置 key、避免硬编码域名。Google/GitHub 归一化函数同步调用该函数（不传 base，仅做协议白名单校验）。

**读取层兜底**：`_public_user_payload` 输出前对 `resolved_avatar_url` 调用同一个 `_normalize_avatar_url`。存量相对路径记录按 `/avatars/` 前缀识别为 HF 头像并补全（该路径格式为 HF 独有；如未来出现其它 provider 相对路径，沿用各自 base_url 规则扩展）。这样**无需数据库迁移**，存量与新增数据同时修复，且不改变 `avatar_url = ''` 的「用户主动放弃第三方头像」语义。

**oauth_accounts 表**：`_insert_oauth_account_with_conn` 使用同一个已归一化的 profile，无需额外处理。

## 模块关系图（变更前 / 后）

```mermaid
flowchart LR
    subgraph BEFORE["变更前"]
        HF1["HF whoami-v2\navatarUrl=/avatars/x.svg"] -->|原样落库| DB1[(users.avatar_url\n相对路径)]
        DB1 --> PAY1["_public_user_payload\n直接透传"]
        PAY1 --> FE1["前端 ^https?:// 判定\n→ 空串 → 预设头像"]
    end

    subgraph AFTER["变更后"]
        HF2["HF whoami-v2\navatarUrl=/avatars/x.svg"] -->|归一化写入| NORM["_normalize_avatar_url\nconstants.py"]
        CFG["HUGGINGFACE_OAUTH_PROFILE_URL\n(已登记配置 key)"] -->|urlsplit 推导 base| NORM
        NORM -->|绝对 URL| DB2[(users / oauth_accounts)]
        DB2 --> PAY2["_public_user_payload\n输出前兜底归一化"]
        PAY2 -->|绝对 URL| FE2["前端 ^https?:// 判定通过\n→ 显示 HF 头像"]
        DB3[(存量相对路径)] -->|/avatars/ 前缀识别| PAY2
    end
```

图说明：写入层与输出层共用同一个纯工具函数，存量数据经输出层兜底，无需数据库迁移。

## 修改内容

1. `backend/api/auth/constants.py`：新增 `_huggingface_base_url()`（从已登记配置 key 推导站点基址）与 `_normalize_avatar_url()`（相对路径补全 / 协议白名单）。
2. `backend/api/auth/oauth.py`：三个 provider 的 profile 归一化统一接入 `_normalize_avatar_url`；HF 传 `provider="huggingface"` 启用相对路径补全。
3. `backend/api/auth/routes.py`：`_public_user_payload` 输出前对存量 `/avatars/` 相对路径兜底补全。
4. `backend/tests/test_oauth_avatar_url.py`：新增 7 项回归测试。

## 修改原因

HF `whoami-v2` 官方返回相对路径头像，原实现未归一化，导致第三方头像在用户中心与偏好设置页始终不显示。修复前用户需重新登录也无法自愈（数据库中已存相对路径）。

## 影响范围

认证 · OAuth 登录/注册/绑定、用户中心头像展示、账号偏好设置页。数据库结构无变更，存量数据通过读取层兜底修复。

## 解决方案

采纳方案 C（后端写入归一化 + 读取兜底），否决前端放宽白名单（会 404）与前端硬拼域名（无 provider 信息、违反 SSOT）。详见上文「候选方案对比」。

## 性能指标

未实测（纯字符串处理，无 I/O 增量）。

## 测试方案

**Agent 已执行**：
- `./.venv/Scripts/python.exe -m unittest tests.test_oauth_avatar_url -v` — 7/7 通过
- `./.venv/Scripts/python.exe -m unittest discover -s tests -q` — 150/150 通过
- `python Scripts/CheckStructureTree.py` — 781/781，漏登记 0，幽灵条目 0
- `python Scripts/CheckConfigRegistry.py` — B1–B4 / F1–F3 全绿
- 平台红线自查：`backend/api/` 源码零命中；`deploy/.env` 生产基线未被破坏

**待用户实机验证**：
1. 以 HF 账号登录，用户中心头像应显示 HF 头像而非预设图
2. 账号中心 → 偏好设置页，「第三方头像」提示与图片应正常出现
3. 存量用户（如 id=88）无需重新注册即可生效

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `backend/api/auth/constants.py` | 新增头像 URL 归一化工具与 HF 基址推导 |
| `backend/api/auth/oauth.py` | 三个 provider profile 接入归一化 |
| `backend/api/auth/routes.py` | 输出层兜底兼容存量相对路径 |
| `backend/tests/test_oauth_avatar_url.py` | 新增回归测试（7 项） |
| `README.md` | 版本号 V3.7.22 → V3.7.23（三处） |
| `Docs/Guide/CHANGELOG.md` | 顶部追加 V3.7.23 条目 |
| `Docs/LLM_record/26-12/2026-12-05/2026-12-05-fix-hf-oauth-avatar-url.md` | 本文 |

## 遗留与风险

- HF 头像为外部资源，若 HF 站点不可达仍会回退（前端 `oauthAvatarFailed` 机制），属预期降级。
- 如未来新增 provider 且返回相对路径，需在其归一化函数中传入对应 base；当前工具函数对无 provider 的相对路径返回空串，属安全默认。
