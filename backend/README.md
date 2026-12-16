---
title: WebGIS
emoji: 🌍
colorFrom: blue
colorTo: green
sdk: docker
pinned: false
---

!!!!!!!!!!开头不可以改变，否则服务器罢工！！！！！！！！！！

# WebGIS Backend
Powered by FastAPI and Docker.

WebGIS 后端服务（FastAPI，Python 3.12），17 组 `/api/*` 路由。HF Space 政策禁止 `/proxy/*` 与 `/tiles/*` 中转，故本仓**不含**通用代理、瓦片代理与 GCJ-02 纠偏——这些能力由独立仓 `tile-proxy`（`vpn.negiao.cn`）承接。底图下载与坐标往返是**本地计算管线**（抓瓦片 → rasterio 本地合成 GeoTIFF，不做内容中转），V3.7.28 起已回归本仓 `domains/tiles/`。

实际路由（据 2026-12-01 代码核对）：
- 认证：`/api/auth/*`（邮箱、Google / GitHub / Hugging Face OAuth、游客签发与配额）
- Agent 对话：`/api/agent/*`、`/api/admin/agent/*`（三种 Key 模式 + 配额）
- 空间分析：`/api/v1/spatial`（8 算子，Shapely 2.x + pyproj）
- 外部代理：`/api/proxy/*`（**仅白名单** `amap/*`、`search/nominatim`、`geo/epsg`、`ipapi/country`）
- 历史影像：`/api/historical-imagery/*`（ESRI Wayback 元数据缓存与适配，SQLite 缓存；**不中转瓦片、不自建 WMTS**。对外共享 / ArcGIS Pro / QGIS 请直接使用响应中的 `wmts_capabilities_url`，即 ESRI 官方 `https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/WMTS/1.0.0/WMTSCapabilities.xml`）
- 统计与实时：`/api/statistics/*`、`/api/log-visit`、`/api/monitor/*`（UV/PV、SSE 日志流、在线 presence）
- 管理：`/api/admin/*`、`/api/admin/api-keys/*`、`/api/runtime-config/*`（运行时配置、Key 池）、`/api/webhook`

详见根 README「系统架构 · 后端 API 面」与 [deployment-relationship.md](../Docs/Architecture/deployment-relationship.md)。

> 🧭 **文档导航**：项目总览见 [根 README](../README.md) · 完整版本历史见 [CHANGELOG](../Docs/Guide/CHANGELOG.md) · 架构文档见 [Docs/Architecture/](../Docs/Architecture/) · 开发约定见 [dev-conventions.md](../Docs/Guide/dev-conventions.md)

## 数据库损坏-挽救措施(Git Bash 运行)
### 1、dump
```bash
sqlite3 webgis_auth.db.corrupted ".dump" > repair.sql
```
**作用原理：**
该命令会绕过损坏的 B-Tree 索引，直接以行级扫描模式（Scan Mode）死磕底层的二进制数据页。它会将所有没损坏的表结构（CREATE TABLE）和能抢救出来的每一行数据（INSERT）全部翻译并抽离成一个纯文本的 .sql 脚本。
### 2、recover
```bash
sqlite3 webgis_auth.db.corrupted ".recover" > repair.sql
```
**作用原理：**
这是 SQLite 专门针对“严重文件损坏”推出的高级恢复指令。它的容错率比 `.dump` 更高，它甚至会去深度扫描那些被标记为已删除、但还没有被新数据物理覆盖的底层碎片数据，尽可能多地把孤立的数据页拼接还原出来。

**适用场景：**
- 数据库严重损坏，`.dump` 无法导出或导出数据极少
- 需要最大程度找回已删除但未覆盖的历史数据
- SQLite 版本 ≥ 3.29.0（现代 Linux 发行版/容器均满足）

## 🏛️ 架构文档

平台各功能架构说明统一沉淀于 [`Docs/Architecture/`](../Docs/Architecture/)，完整跳转索引表见根 README「按意图导航」。

后端重点相关（含实现详解）：

- 📐 [空间分析后端](../Docs/Architecture/spatial-analysis-backend.md) · 🧰 [实用工具（底图下载 download_xyz）](../Docs/Architecture/utility-tools.md) · 🔐 [账号体系与 AI 配额](../Docs/Architecture/account-system-ai-quota.md)
- 🌐 [丰富底图源（含 GCJ-02 纠偏代理）](../Docs/Architecture/basemap-source-system.md) · 🛣️ [路径规划](../Docs/Architecture/route-planning.md)

---

## 0. 项目结构

后端完整文件树（`backend/` 全部文件及注释）统一维护于 [`Docs/Guide/backend-structure.md`](../Docs/Guide/backend-structure.md)，本 README 不再重复维护，避免多处同步。

> 后端完整版本历史与每次结构变更说明已统一维护于根目录 [更新日志 CHANGELOG](../Docs/Guide/CHANGELOG.md) 及 [`Docs/`](../Docs/) 下按日期归档的维护日志。

### 0.1 HF Space 部署形态（V3.5.31+）

全栈单容器（nginx :7860 对外总入口）：nginx 静态前端 + FastAPI(:8000) + GeoServer(:8080) 三服务同容器。其中 `/geoserver/*` 由 nginx 反代至容器内 Tomcat，反代段已做 `X-Forwarded-Proto/Host/Port` 归一化转发与安全响应头加固；GeoServer Proxy Base URL 在每次启动时由 start.sh 经 REST API 自动注入为 `https://negiao-webgis.hf.space/geoserver`（数据目录 ephemeral，需启动期重写；可用 `GEOSERVER_PUBLIC_URL` / `GEOSERVER_ADMIN_USER` / `GEOSERVER_ADMIN_PASSWORD` 环境变量覆盖）。⚠️ 禁止向 data_dir 手写预置 `global.xml`：XStream 反序列化缺失段落（如 `<jai>`）会使状态页渲染 NPE（V3.5.33），配置一律交由 GeoServer 首启自生成。详见 [deploy/Dockerfile](../deploy/Dockerfile) 与维护日志 `Docs/LLM_record/26-08/2026-08-24/`。

## 1. 认证系统

### 1.1 三类登录身份

1. 游客
- 用户名：user
- 密码：123
- 角色：guest
- 说明：必须手动输入密码 123 才能登录

2. 注册用户
- 用户自行注册邮箱账号、昵称和密码
- 角色：registered
- 说明：新账号必须完成邮箱验证码校验；昵称仅用于展示，可重复、可修改

3. 管理员
- 用户名：**`admin`**（固定，不是 super_admin）
- 密码：L3 环境变量 `SUPER_USER`（HF Secrets / 系统环境变量）
- 本地开发：`APP_ENV=development` 且未设 `SUPER_USER` 时为 `123456`
- 角色：admin
- 说明：密码只经统一配置 loader（`backend/config`）读取，不进数据库、不进前端；`admin`/`user` 禁止绑定 OAuth

### 1.2 持久化存储（HF Space /data）

认证信息存储使用 SQLite，默认路径：
- /data/webgis_auth.db

这意味着在 Hugging Face Space 挂载持久化卷后，容器重启不会丢失注册用户与会话数据。

当 /data 不可写时，服务会自动回退到本地目录：
- ./data/webgis_auth.db

### 1.2.1 管理员账号配置（无需 SQL）

管理员不走数据库初始化：账号固定为 `admin`，密码来自 L3 环境变量 `SUPER_USER`
（生产配在 HF Space Secrets；本地开发 `APP_ENV=development` 时缺省 `123456`）。
角色由代码按用户名归一化（`normalize_role`），数据库中的管理员角色字段不被信任。
分层与登记见 [`deploy/.env.example`](../deploy/.env.example) 与 [`Docs/Guide/configuration.md`](../Docs/Guide/configuration.md)。

### 1.3 认证相关接口

1) 注册普通用户
```bash
curl -X POST "http://localhost:7860/api/auth/register" \
  -H "Content-Type: application/json" \
  -d '{"email":"demo@example.com","email_code":"123456","display_name":"Demo","password":"abc12345"}'
```

2) 邮箱账号登录
```bash
curl -X POST "http://localhost:7860/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"demo@example.com","password":"abc12345"}'
```

3) 旧用户名登录并绑定邮箱
```bash
# 仅适用于无已验证邮箱的旧用户；返回 requires_email_binding=true 的受限 session
curl -X POST "http://localhost:7860/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"old_username","password":"<old_password>"}'

# 使用受限 session 绑定邮箱，成功后返回新 token
curl -X POST "http://localhost:7860/api/auth/bind-email" \
  -H "Authorization: Bearer <restricted_token>" \
  -H "Content-Type: application/json" \
  -d '{"email":"old-user@example.com","code":"123456","current_password":"<old_password>"}'
```

4) 游客登录
```bash
curl -X POST "http://localhost:7860/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"user","password":"123"}'
```

5) 管理员登录
```bash
curl -X POST "http://localhost:7860/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<SUPER_USER 或本地开发 123456>"}'
```

6) Google/GitHub OAuth 登录与账号绑定
```bash
# 浏览器打开：一键登录/自动注册
http://localhost:7860/api/auth/oauth/google/start
http://localhost:7860/api/auth/oauth/github/start

# 已登录邮箱用户：获取第三方绑定授权 URL
curl "http://localhost:7860/api/auth/oauth/google/bind/start" \
  -H "Authorization: Bearer <token>"

# 查询已绑定第三方账号
curl "http://localhost:7860/api/auth/oauth/accounts" \
  -H "Authorization: Bearer <token>"
```

7) 查询当前登录用户
```bash
curl "http://localhost:7860/api/auth/me" \
  -H "Authorization: Bearer <token>"
```

8) 退出登录
```bash
curl -X POST "http://localhost:7860/api/auth/logout" \
  -H "Authorization: Bearer <token>"
```

9) 修改当前账号密码
```bash
curl -X POST "http://localhost:7860/api/auth/change-password" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"current_password":"<old_password>","new_password":"<new_password>"}'
```

10) 修改昵称
```bash
curl -X POST "http://localhost:7860/api/auth/change-display-name" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"新的昵称"}'
```

## 2. 现有 API 如何使用

路由定义见 `backend/api/`，各文件顶部注释含使用示例。常用接口：

### 2.1 外部代理 API（白名单）

仅四类白名单，非通用代理：
- `GET /api/proxy/amap/*`（地名 / 地理编码 / 天气 / IP）
- `GET /api/proxy/search/nominatim`
- `GET /api/proxy/geo/epsg/{code}/proj4`
- `GET /api/proxy/ipapi/country`

瓦片代理与 GCJ-02 纠偏**不在本仓**，由 `tile-proxy`（`vpn.negiao.cn`）承接，见 [tile-rectify-system.md](../Docs/Architecture/tile-rectify-system.md)。

### 2.2 访客统计 API

接口：
- POST /api/log-visit
- 需要登录 token（Authorization: Bearer <token>）

示例：
```bash
curl -X POST "http://localhost:7860/api/log-visit" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{}'
```

可选模拟代理 IP：
```bash
curl -X POST "http://localhost:7860/api/log-visit" \
  -H "Authorization: Bearer <token>" \
  -H "X-Forwarded-For: 8.8.8.8" \
  -H "User-Agent: Mozilla/5.0" \
  -d '{}'
```

## 3. 受保护接口

鉴权实现见 `backend/api/auth/`；三级身份 `guest` / `registered` / `admin`，游客配额与 AI 配额独立计数。

主要受保护接口：
- `POST /api/log-visit`
- `/api/agent/*`（对话与配额）
- `/api/admin/*`、`/api/admin/api-keys/*`（管理）
- `/api/statistics/*`（统计看板）

公开接口：
- `GET /`、`GET /health`
- `/api/auth/*`（注册、登录、OAuth 回调、游客签发）
- `/api/proxy/*`（四类白名单）
- `/api/runtime-config/*`（公开运行时配置）

受限绑定 session 可访问：
- POST /api/auth/bind-email

登录后可访问：
- GET /api/auth/me
- POST /api/auth/logout
- POST /api/auth/change-password
- POST /api/auth/change-avatar
- POST /api/auth/change-display-name

## 4. 环境变量

最少需要：
- SUPABASE_URL
- SUPABASE_KEY

认证与登录可选配置：
- AUTH_DB_PATH=/data/webgis_auth.db
- AUTH_SESSION_EXPIRE_HOURS=4
- AUTH_PASSWORD_HASH_ITERATIONS=120000

Google/GitHub OAuth 一键登录（回调地址自动推导，无需单独配置 REDIRECT_URI）：
- GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET
- GITHUB_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_SECRET
- OAUTH_STATE_SECRET（生产必填；APP_ENV=development 有内置兜底）
- BACKEND_PUBLIC_URL / FRONTEND_PUBLIC_URL（推导 OAuth 回调 `{base}/api/auth/oauth/{provider}/callback` 与前端回跳；可用 GOOGLE/GITHUB_OAUTH_REDIRECT_URI、FRONTEND_OAUTH_SUCCESS/FAILURE_URL 显式覆盖）
- 第三方控制台 Authorized redirect URI 必须与推导/覆盖结果完全一致

> 配置全集与三层安全模型（L1/L2/L3）权威清单见 `deploy/.env.example`；统一读取入口为 `backend/config` 包。
> HF 生产环境 OAuth 完整配置操作手册（控制台逐步申请、Secrets 配置、验收自检、排错速查）见 [`Docs/Guide/oauth-deployment.md`](../Docs/Guide/oauth-deployment.md)。

Agent 对话可选配置：
- Agent 主密钥：登录 admin → 用户中心 → API 密钥管理 → Agent，写入 `agent_api_key`（旧 env `AGENT_API_KEY` 仅兼容存量兜底）
- Agent 非密默认：`AGENT_BASE_URL=https://api.qnaigc.com/v1`、`AGENT_MODEL=deepseek-V3-0324`
- LLM 运行参数：优先用 Admin 面板「LLM 对话参数配置」写入 L2 `system_config`，不要硬编码到 HF Secrets

代理安全可选配置：
- PROXY_VERIFY_SSL=true
- PROXY_ALLOW_PRIVATE_HOSTS=false

运行时地图 Token 可选配置：
- RUNTIME_CONFIG_ALLOWED_ORIGINS=https://negiao.github.io,https://your-domain.com

示例（.env）：
```bash
SUPABASE_URL=https://your-project-id.supabase.co
SUPABASE_KEY=your-anon-public-key
AUTH_DB_PATH=/data/webgis_auth.db
```

## 5–6. 能力归属（下载已回归本仓 / 纠偏已迁出）

- **在线底图下载（GeoTIFF）**：V3.7.28 起 `/api/download/*` **已恢复本仓** `domains/tiles/download/`，由 `app.py` 无条件挂载（本地与 HF 同一份入口，故 HF 上该路由可达；本仓不含 `/proxy/*`、`/tiles/*` 中转）。支持指定分辨率 / 指定瓦片层级双模式、可选重采样与范围裁剪；前端基址跟随 `VITE_BACKEND_URL`（本地同源 vite proxy，线上 HF URL），`VITE_DOWNLOAD_SERVICE_URL` 留空。见 [download-service.md](../Docs/Architecture/download-service.md)。
- **影像坐标往返**：`/api/georef/{estimate,export,restore}`（V3.7.28 新增）把框选底图导出为内嵌坐标的 PNG，外部 AI 编辑后无损回注 GeoTIFF。按用户决策**不扣下载配额**，仅按配额主体做 `GEOREF_RATE_LIMIT_*` 频率限制（`estimate` 不计入）。
- **GCJ-02 / BD-09 瓦片纠偏**：由独立仓 `tile-proxy`（`vpn.negiao.cn/proxy/*`）承接；HF Space 政策禁止在本仓挂载 `/proxy/*`、`/tiles/*`。见 [tile-rectify-system.md](../Docs/Architecture/tile-rectify-system.md)。

---

<!-- 以下为迁出前的历史 API 文档，仅供追溯，不再适用于当前部署：

### 功能概述（历史）
支持从任意 Web Mercator (EPSG:3857) 瓦片源异步下载指定范围的底图，并输出为地理参考的 GeoTIFF 格式。

#### API 端点

| 方法 | 路由 | 说明 |
|------|------|------|
| POST | `/api/download/tasks` | 创建下载任务 |
| GET | `/api/download/tasks/{task_id}` | 查询任务状态 |
| GET | `/api/download/tasks/{task_id}/file` | 下载生成的 GeoTIFF 文件 |

#### 请求示例

```bash
# 1. 创建下载任务
curl -X POST http://localhost:7860/api/download/tasks \
  -H "Content-Type: application/json" \
  -d '{
    "tile_url_template": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    "bbox": {
      "minLon": 114.2,
      "minLat": 29.5,
      "maxLon": 114.3,
      "maxLat": 29.6
    },
    "crs": "EPSG:4326",
    "resolution_m": 30,
    "format": "GeoTIFF"
  }'

# 返回
{
  "task_id": "abc123",
  "status": "pending",
  "progress": 0,
  "message": "Task created"
}

# 2. 轮询任务状态
curl http://localhost:7860/api/download/tasks/abc123

# 3. 下载 GeoTIFF
curl -O http://localhost:7860/api/download/tasks/abc123/file
```

#### 核心实现细节

- **并发控制**：使用 `asyncio.Semaphore(10)` 限制并发瓦片下载数
- **内存优化**：Rasterio Window streaming，无需一次性加载全部瓦片
- **坐标转换**：自动支持 EPSG:3857 (Web Mercator) 范围计算
- **任务持久化**：SQLite 数据库记录任务历史
- **自动清理**：后台调度器每分钟清理超过 30 分钟的过期任务

---

## 6. 🆕 GCJ-02 实时纠偏代理

### 功能概述
针对中国境内地图数据的坐标系转换代理，支持实时转换请求。

#### API 端点

| 方法 | 路由 | 说明 |
|------|------|------|
| GET | `/proxy/gcj2wgs/{lon}/{lat}` | GCJ-02 → WGS84（火星坐标 → 真实坐标）|
| GET | `/proxy/wgs2gcj/{lon}/{lat}` | WGS84 → GCJ-02（真实坐标 → 火星坐标）|

#### 使用场景

1. **GCJ-02 瓦片转 WGS84**：
   ```javascript
   // 高德地图瓦片 → 标准 GPS
   fetch('/proxy/gcj2wgs/116.4074/39.9042')
     .then(r => r.json())
     .then(data => console.log(data)) 
     // { lon: 116.3974, lat: 39.8932 }
   ```

2. **WGS84 数据上传至高德地图**：
   ```javascript
   // 用户标记的 GPS 点 → 高德坐标系
   fetch('/proxy/wgs2gcj/116.3974/39.8932')
     .then(r => r.json())
     .then(data => {
       // 用转换后的坐标添加到高德地图
       amap.add(new AMap.Marker({
         position: [data.lon, data.lat]
       }))
     })
   ```

#### 技术细节

- 采用 Everyhing 算法或等效坐标系转换库
- 前端透明调用，无需修改业务逻辑
- 支持单点转换和批量转换（后期扩展）

-->

---

## 7. 本地启动

后端**不支持裸 `uvicorn`**，须通过 Docker 单容器运行：

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

文档地址：
- Swagger UI: http://localhost:7860/docs
- ReDoc: http://localhost:7860/redoc

## 8. Docker Compose 一键启动（推荐）

### 8.1 Docker 容器文件结构

Docker 启动后，宿主机 `backend/` 目录与容器内 `/app/` 的映射关系如下：

```
宿主机 (WebGIS-Dev/)                    容器内
─────────────────────                   ──────
backend/        ──挂载──►               /app/
  ├── app.py                            ├── app.py          ← FastAPI 入口
  ├── api/                              ├── api/            ← 实时同步
  ├── config/                           ├── config/         ← 实时同步
  ├── services/                         ├── services/       ← 实时同步
  ├── utils/                            ├── utils/          ← 实时同步
  ├── data/                             ├── data/
  ├── tests/                            ├── tests/
  ├── pyproject.toml                    ├── pyproject.toml
  └── uv.lock                           └── uv.lock

deploy/.env     ──挂载──►               /app/.env          ← 只读
deploy/.env.local ──挂载──►             /app/.env.local    ← 只读

                                        /app/.venv/        ← 匿名卷（隔离）
```

**挂载规则说明：**

| 宿主机路径 | 容器内路径 | 模式 | 说明 |
|---|---|---|---|
| `backend/` | `/app/` | 读写 | 代码实时同步，配合 `--reload` 自动重启 |
| `../deploy/.env` | `/app/.env` | 只读 `:ro` | 部署基线配置（deploy/ 收敛处），容器内不可改 |
| `../deploy/.env.local` | `/app/.env.local` | 只读 `:ro` | 本地开发覆盖配置 |
| （匿名卷） | `/app/.venv/` | 读写 | 隔离容器内依赖，不映射宿主机 `.venv` |

> 所有业务代码在容器内 `/app/` 下运行；`uvicorn` 启动命令为 `uv run uvicorn app:app --host 0.0.0.0 --port 7860 --reload`。

```bash
# 项目根目录执行
docker compose -f deploy/docker-compose.yml up -d

# 检查服务状态
docker compose -f deploy/docker-compose.yml ps

# 查看日志
docker compose -f deploy/docker-compose.yml logs -f api
docker compose -f deploy/docker-compose.yml logs -f web

# 停止服务
docker compose -f deploy/docker-compose.yml down
```

服务地址：
- 前端：http://localhost:5173
- 后端 API：http://localhost:7860
- 后端文档：http://localhost:7860/docs

---

## 9. 前端联调要点

前端请求受保护接口时，请在请求头中带上 token：
```http
Authorization: Bearer <token>
```

当前前端已接入：
- 登录页真实调用 /api/auth/login 和 /api/auth/register
- 路由守卫拦截未登录访问 /home
- API 客户端自动附加 Authorization 头


---

> 📜 更早的后端版本记录（含 V3.0.2 Agent Chat 配置同步修复、零配置模型选取设计等历史说明）已归档：完整版本历史见根目录 [更新日志 CHANGELOG](../Docs/Guide/CHANGELOG.md)，逐项变更见 [`Docs/`](../Docs/) 下按日期归档的维护日志。Agent Chat 与账号配额的当前架构见 [account-system-ai-quota.md](../Docs/Architecture/account-system-ai-quota.md)。
