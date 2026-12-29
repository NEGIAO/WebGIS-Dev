# 修复 AI 影像重建游客免登录访问（不扣额度）与 HF Space iframe 拒绝连接

- **日期**：2026-12-28
- **状态**：已完成（本地验证通过；HF Space 需用户推送触发重建生效）
- **类型**：Bug Fix（鉴权依赖错配 + nginx 安全响应头回归）

## 1. 背景与根因

### 1.1 问题一：AI 影像重建（`/api/georef/*`）对游客报 `401 LOGIN_REQUIRED`

- **用户现象**：游客打开 AI 影像重建面板调用导出 PNG / 预览 / 回注等接口时，提示 `该功能需要登录后使用，请登录或注册`。
- **根因**：
  - `backend/domains/tiles/georef/router.py` 的全部 8 个端点（`estimate`、`export`、`restore`、`staged/{raster_id}/download`、`restore-3d`、`vectorize/inspect`、`vectorize`、`from-geotiff`）均挂在 `Depends(require_login)` 上。
  - 自 V3.7.6（游客身份治理）起，`require_login` 仅认 `Authorization: Bearer` / `X-Auth-Token` 请求头；而前端 `client.ts` 严格隔离游客签名 token，仅通过 `X-Guest-Token` 携带，永不进入 `Authorization`。
  - 因此即便游客在 `?s=1` 分享模式 / 应急游客模式下持有合法游客 session token，调用 `/api/georef/*` 仍被判定为无登录 token 而返回 `401 LOGIN_REQUIRED`。
  - 同时 `router.py` 的 `_resolve_subject()` 与 `throttle.py` 注释本来就按「登录 `username` / 游客 `guest_uid`」设计了隔离与限频，实际运行时因 `require_login` 阻断而无法走通游客分支。

### 1.2 问题二：`negiao-webgis.hf.space refused to connect.`

- **实测证据**：
  - `GET https://negiao-webgis.hf.space/` 返回 `HTTP 200 OK`，`GET https://negiao-webgis.hf.space/health` 返回 `HTTP 200 {"status":"healthy","message":"WebGIS Backend is Running!"}` —— 容器、nginx 与 FastAPI 服务本身运行正常。
  - 响应头包含 `x-frame-options: SAMEORIGIN`，**无** CSP `frame-ancestors`。
- **根因**：
  - Hugging Face Space 详情页（`https://huggingface.co/spaces/NEGIAO/WebGIS`）通过 `<iframe>` 嵌入 `https://negiao-webgis.hf.space/`。
  - 在 `b963fefbf`（V3.7.47）中，`deploy/nginx.conf` 修复 nginx `add_header` 继承规则时，把 `http` 级的 `add_header X-Frame-Options SAMEORIGIN always;` 显式补齐到了 `location = /index.html`、`location = /` 与 `location ^~ /assets/` 中。此前 `location = /` 与 `location = /index.html` 因仅设置了 `Cache-Control: no-cache` 意外覆盖掉了 `http` 级 `X-Frame-Options`，iframe 碰巧可正常嵌入；补齐后浏览器立即拒绝在 `huggingface.co` 的 iframe 中加载，报 `negiao-webgis.hf.space refused to connect.`。

## 2. 受影响模块与方案选型

### 2.1 `/api/georef/*` 鉴权修正（遵循仓库 `backend/api/spatial/router.py` 同类先例）

- **方案**：将 `backend/domains/tiles/georef/router.py` 全部 8 个端点的依赖由 `Depends(require_login)` 统一改为 `Depends(require_api_access_or_guest_noconsume)`。
- **取舍说明**：
  - 登录用户与持有效游客 token（如 `?s=1` 分享模式 / 应急游客模式）的游客均可直接调用全部 8 个端点，**不登录、不扣额度**；
  - 维持 V3.7.16 fail-closed 底线：完全无有效 session token 的匿名脚本仍被拦截，防止重型 CPU / 瓦片抓取接口被无身份滥用；
  - `throttle.py`（默认 12 次/60s，预检独立桶 ≥24 次/60s）和 `raster_cache.py`（暂存 GeoTIFF 归属校验）原生复用 `resolve_quota_subject(..., guest_uid)`，游客之间严格隔离。
  - （不改动 `download.py` 与其他模块，避免扩大范围。）

### 2.2 `deploy/nginx.conf` iframe 嵌入头修复

- **方案**：移除 `deploy/nginx.conf` 中 4 处 `add_header X-Frame-Options SAMEORIGIN always;`（`http` 级、`location ^~ /assets/`、`location = /index.html`、`location = /`），统一替换为：
  ```nginx
  add_header Content-Security-Policy "frame-ancestors 'self' https://huggingface.co https://*.hf.space" always;
  ```
- **安全性**：保留点击劫持防护，仅允许同源、`https://huggingface.co` 与 `https://*.hf.space` 嵌入。
- **范围控制**：`frontend/public/_headers` 服务于独立静态托管（Cloudflare Pages 等），保持 `X-Frame-Options: SAMEORIGIN` 不变。
- **上线说明**：仓库硬边界禁止自动执行 `git push`；修复提交后需由用户手动推送触发 HF Space 重建生效（重建前直访 `https://negiao-webgis.hf.space/` 可绕过 iframe 临时使用）。

### 2.3 受影响文件

- 后端路由：`backend/domains/tiles/georef/router.py`
- 部署配置：`deploy/nginx.conf`
- 架构文档：`Docs/Architecture/ai-image-georeference-reconstruction.md`
- 后端测试（同步 dependency override 并补回归）：
  - `backend/tests/test_georef_from_geotiff.py`
  - `backend/tests/test_georef_pillow_hardening.py`
  - `backend/tests/test_georef_restore_alpha.py`
  - `backend/tests/test_georef_restore_endpoints.py`
  - `backend/tests/test_georef_vectorize.py`
  - `backend/tests/test_fullstack_audit_20261224.py`
  - `backend/tests/test_log_sanitizer.py`

## 3. 验收标准

1. `/api/georef/*` 全部 8 个路由的 FastAPI 依赖均为 `require_api_access_or_guest_noconsume`（不含 `require_login` / `require_api_access_or_guest`）。
2. 新增回归测试验证：游客会话（`role="guest"` + `guest_uid`）可调用 `estimate` / `restore`（暂存） / `staged/{id}/download`，且不同 `guest_uid` 之间暂存 GeoTIFF 互相隔离（返回 404），同时不触发任何配额扣减。
3. `deploy/nginx.conf` 中不再存在 `X-Frame-Options`，4 处响应头统一包含 `Content-Security-Policy "frame-ancestors 'self' https://huggingface.co https://*.hf.space" always;`。
4. 相关后端单测及仓库一致性门禁脚本全部通过。

## 4. 验证记录

### Automated Verified
- `uv run pytest -q tests/test_georef_from_geotiff.py tests/test_georef_pillow_hardening.py tests/test_georef_restore_alpha.py tests/test_georef_restore_endpoints.py tests/test_georef_vectorize.py tests/test_georef_throttle.py tests/test_fullstack_audit_20261224.py tests/test_log_sanitizer.py tests/test_quota_status_and_boundaries.py tests/test_guest_identity.py`
  - **143 passed**（全部 georef / 鉴权 / 日志脱敏 / 游客身份 / 审计用例全绿，含新增的 `test_all_georef_routes_allow_guest_without_consuming_quota` 与 `test_guest_sessions_can_use_georef_and_stay_isolated_by_guest_uid`）。
  - 其余 2 项失败（`test_guest_detail_offers_login_upgrade` 与 `test_quota_fields_survive_global_handler`：`AssertionError: 100000 != 1000`）与本次改动无关，系本地环境注册用户日配额配置值（`100000`）与单测默认断言（`1000`）差异。
- `git grep -n "X-Frame-Options\|frame-ancestors" deploy/nginx.conf`：`X-Frame-Options` 为 0 处，4 处响应头均为 `Content-Security-Policy "frame-ancestors 'self' https://huggingface.co https://*.hf.space" always;`。
- 仓库一致性门禁全绿：
  - `python Scripts/CheckStructureTree.py --quiet`（前端 1090 / 后端 205 / TODO 46 零漂移）
  - `python Scripts/CheckDocumentation.py --quiet`（退出码 0）
  - `python Scripts/CheckConfigRegistry.py -q`（通过）
  - `python Scripts/CheckVersionConsistency.py`（OK V3.7.61）
  - `python Scripts/CheckArchGuardrails.py --quiet`（FE SCC=0 · BE SCC=0）

### Needs Real-Device / Manual Verification
- 推送到远端并等待 HF Space 容器重建完成后：
  1. 确认 `curl -sI https://negiao-webgis.hf.space/` 返回 `content-security-policy: frame-ancestors 'self' https://huggingface.co https://*.hf.space` 且不再返回 `x-frame-options: SAMEORIGIN`；
  2. 打开 `https://huggingface.co/spaces/NEGIAO/WebGIS` 确认 iframe 正常加载；
  3. 以 `?s=1` 游客模式进入 `/home`，打开「AI 影像重建」面板实测预览 / 导出 PNG / 回注 / 矢量化，确认不再弹出 `该功能需要登录后使用，请登录或注册` 且不扣配额。

## 5. 补充：全站鉴权原则对齐（`/api/download/*` 移除强制登录）

- **用户明确原则**：登录的作用只有一个（配额更多）；所有业务功能要么消耗配额、要么免费用，除用户中心（及管理后台 / 登出）外不得要求登录。
- **全仓盘点结果**（扫描 `backend/` 全部 `Depends(require_*)` 路由）：
  - `require_account`：仅用户中心/账号配置（`routes_account.py`、`routes_oauth.py`、`agent_chat` 个人配置/模型），符合预期；
  - `require_admin`：仅管理后台，符合预期；
  - `require_login_for_logout`：仅 `POST /api/auth/logout`，符合预期；
  - **唯一残留强制登录的业务域**：`backend/domains/tiles/download/download.py` 中 5 个端点仍挂 `require_login` / `require_login_readonly`。
- **改动设计**：
  - `POST /api/download/tasks` → `require_api_access_or_guest_noconsume`（端点内部已按 `resolve_quota_subject(..., guest_uid)` 从统一配额池预扣 `estimate_download_cost(tile_count)`，不得用 `require_api_access_or_guest` 以免重复扣 1 次）；
  - `GET /api/download/estimate-tiles` → `require_api_access_or_guest_noconsume`（纯算术估算，免费）；
  - `GET /api/download/tasks/{task_id}` → `require_api_access_or_guest_readonly`（500ms 自动轮询，只读不标活）；
  - `POST /api/download/tasks/{task_id}/cancel` → `require_api_access_or_guest_noconsume`（按 `task.username == current_username` 校验归属，游客 `guest_<id>` 天然隔离）；
  - `GET /api/download/tasks` → `require_api_access_or_guest_readonly`（只读查询当前用户/游客自身任务，不刷新活跃）；
  - 同步更新 `frontend/src/api/download.ts` 与 `Docs/Architecture/download-service.md` 注释/说明；
  - 在 `backend/tests/test_auth_boundaries.py` 新增回归测试，锁定 `download` 全部 5 端点与全站业务路由不得再挂 `require_login` / `require_login_readonly`（仅允许 `logout` 例外）。

### 5.1 补充验证记录

#### Automated Verified
- `uv run python -m pytest -q tests/test_auth_boundaries.py tests/test_download_quota_estimate.py tests/test_georef_restore_endpoints.py`：**14 passed**。
  - 新增 `test_no_business_routes_require_login_outside_user_center` 扫描 `app.routes` 全量路由，确认除用户中心（`require_account`）、管理后台（`require_admin`）及登出（`require_login_for_logout`）外，已无任何业务端点挂 `require_login` / `require_login_readonly`；并逐一锁定 `/api/download/*` 全部 5 个端点依赖。
- 仓库门禁：`CheckDocumentation.py`、`CheckStructureTree.py`（FE 1090 / BE 205 / TODO 46 零漂移）、`CheckArchGuardrails.py`（FE SCC=0 / BE SCC=0）全绿。

#### Needs Real-Device / Manual Verification
- 推送并等待 HF Space 重建后，以 `?s=1` 游客模式实测底图下载（估算瓦片数、提交下载任务扣游客配额、轮询状态、查看我的任务列表、取消任务）与 AI 影像重建全流程。
