# 瓦片下载服务
> 架构核对：2026-12-11 · V3.7.28（以当前代码为准；历史决策记录 `decisions/` 不改写；文中行号仅作导航，以符号名为准）。

> **状态**：✅ 可用，**能力已回归主后端**。V3.7.28 起 `/api/download/*` 由本仓 `domains/tiles/download/` 承担（抓取 / GeoTIFF 拼装 / 重采样 / 裁剪 / 存储均在主后端本地完成）；前端基址跟随 `VITE_BACKEND_URL`——本地 dev 走同源 `/api/download/*`（vite proxy → 7860），线上走 HF URL `https://negiao-webgis.hf.space`。`VITE_DOWNLOAD_SERVICE_URL` 已清空（历史独立节点 `gis.negiao.cn:8443` 不再使用）。
> **引入版本**：见根 [README 版本演进](../../README.md#-版本演进)（本文不硬编码版本号）。
> **相关配置**：`VITE_BACKEND_URL`（主后端基址，下载默认跟随）；`VITE_DOWNLOAD_SERVICE_URL`（可选独立节点覆盖，当前留空）。
> **⚠️ 部署边界（与代码一致）**：`download_router` 由 `backend/app.py` **无条件挂载**，本地与 HF 部署是同一份入口，因此 HF 上该路由**是可达的**。本仓不含任何 `/proxy/*`、`/tiles/*` 中转路由——下载是「抓瓦片→本地合成 GeoTIFF」的本地计算，不是内容中转。是否在 HF 侧开放该能力属部署方的平台政策决策；当前**没有**开关，如需关闭必须改代码加环境闸。

> **历史提示**：§1–§5 保留当初"独立节点 gis.negiao.cn"的方案记录与踩坑（临时资源到期、443 备案拦截等），仅作追溯；现行架构以本节状态框与 V3.7.28 恢复日志为准。

---

## 1. 背景与定位

据根 [README 版本演进](../../README.md#-版本演进)，早期版本起 HF Space 因平台政策删除了 `backend/domains/tiles/download/` 与 `/proxy/*`，
前端下载入口随之失效（调用返回 404）。本仓 `Docs/TODO/plan-download-feature-git-marker.md`
记录了当时的临时处置。

**现行方案（V3.7.28）**：下载能力已迁回主后端 `domains/tiles/download/`，前端与主站共用同源 `/api/download/*`，不再经独立节点。以下为当时的独立节点方案记录（追溯用）。

**两个节点的职责严格分离**（勿混用）：

| 域名 | 归属 | 职责 |
|---|---|---|
| `vpn.negiao.cn` | 香港 VPS（长期） | 仅**瓦片纠偏 / 直通代理**（`/proxy/*`），可代理任意境外瓦片 |
| `gis.negiao.cn` | 腾讯云大陆（**临时一个月，已弃用**） | 曾承接下载任务接口；V3.7.28 起由主后端承担 |

> 下载节点是活动赠送的临时资源，**不作为长期基础设施**；V3.7.28 已迁回主后端，§5.4 迁移路径不再适用。

```mermaid
flowchart LR
    FE["前端<br/>api/download.ts"] -->|"默认：VITE_DOWNLOAD_SERVICE_URL 留空<br/>跟随 VITE_BACKEND_URL"| BE["主后端<br/>/api/download/*"]
    FE -.->|"历史路径（已弃用）"| NODE["下载节点 gis.negiao.cn"]
    BE -->|"抓取瓦片"| UP["瓦片上游<br/>高德 / 天地图 / OSM …"]
    BE -->|"拼装 / 重采样 / 裁剪 GeoTIFF"| DISK["主后端磁盘<br/>TTL 30 分钟后过期"]
    FE -->|"轮询状态 / 下载文件"| BE
```

**现行设计要点**：

- 主后端承担全部重活，前端只做「建任务 → 轮询 → 取文件」三段式；
- 本地 dev 走同源相对路径（vite proxy → 7860），线上走 HF URL，均无端口错配；
- 前端复用主站 `backendAPI`（注入登录 token 或游客签名 token / 设备头），端点通过 `require_api_access_or_guest_noconsume` / `require_api_access_or_guest_readonly` 允许免登录使用；`POST /tasks` 内部按配额主体（登录用户 / 游客）预扣下载额度，其余查询/估算/取消端点不扣配额。

---

## 2. 接口契约

基址：默认 `BACKEND_BASE_URL`（即 `VITE_BACKEND_URL`）——`deploy/.env` 实际值 `https://negiao-webgis.hf.space`，`deploy/.env.local` 为 `/`（同源，vite proxy 转发到 7860）；`deploy/.env.example` 中 `VITE_DOWNLOAD_SERVICE_URL` 为空模板。
所有路径均为 `/api/download/*`，与旧后端完全一致。

| 方法 | 路径 | 用途 | 关键返回 |
|---|---|---|---|
| `GET` | `/api/download/estimate-tiles?bbox=&resolution_m=&zoom=&bbox_crs=` | 预估瓦片数（只读，`resolution_m` 与 `zoom` 二选一） | `{"status":"success","tile_count":24}` |
| `POST` | `/api/download/tasks` | 创建下载任务 | 任务对象（见下） |
| `GET` | `/api/download/tasks/{task_id}` | 查询进度 | 任务对象 |
| `GET` | `/api/download/tasks/{task_id}/file` | 下载产物 | `image/tiff` 流 + `Content-Disposition` |
| `POST` | `/api/download/tasks/{task_id}/cancel` | 取消任务 | `200` |
| `GET` | `/api/download/tasks` | 当前用户/游客任务列表 | `{"tasks":[...]}` |

### 2.1 创建任务的请求体

**双模式互斥**：`resolution_m`（分辨率模式）与 `zoom`（瓦片层级模式）必须**恰好提供一个**，同时提供或都不提供均 400。

```json
{
  "tile_url_template": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  "bbox": [116.30, 39.90, 116.32, 39.92],
  "zoom": 15,
  "bbox_crs": "EPSG:4326",
  "clip_to_extent": false,
  "basemap_name": "verify-test"
}
```

```json
{
  "tile_url_template": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  "bbox": [116.30, 39.90, 116.32, 39.92],
  "resolution_m": 100,
  "resample_to_target": false,
  "bbox_crs": "EPSG:4326",
  "clip_to_extent": true
}
```

约束（前端 `buildTaskPayload` 已校验，后端二次校验）：模板必须含 `{z}` `{x}` `{y}`；`resolution_m ∈ [0.5, 1000]`；`zoom ∈ [0, 22]`。
`bbox_crs` 默认 `EPSG:4326`，传 `EPSG:3857` 时 bbox 为米制 x/y——**估算与建任务都会先归一化到 4326 再算瓦片数**，否则米制范围会被裁到 ±180 而恒算 1 片（预扣额度严重偏低）。

### 2.2 任务对象

```json
{
  "task_id": "202ba06cc2f14cc6ae1167b6021318f1",
  "status": "pending|downloading|success|failed|cancelled",
  "progress": 5.0,
  "message": "正在下载瓦片",
  "file_ready": false,
  "tile_count": 2,
  "tiles_downloaded": 1,
  "estimated_total_seconds": 30,
  "expires_at": "2026-10-26T11:06:18+08:00",
  "expires_in_seconds": 1799,
  "basemap_name": "verify-test"
}
```

**任务 TTL 约 30 分钟**（实测 `expires_in_seconds = 1799`），过期后文件不可取，需重建任务。

### 2.3 文件下载的响应头

```
HTTP/1.1 200 OK
Content-Type: image/tiff
Content-Length: 951
content-disposition: attachment; filename*=UTF-8''verify-test_100m_10_26_10.tif
access-control-expose-headers: Content-Disposition, X-Georef-Aspect-Warning, X-Georef-Downscaled-Warning, Retry-After
```

`Access-Control-Expose-Headers` 由 `backend/app.py` 的 CORS 中间件统一声明（`expose_headers`），
跨域下前端才能读到 `Content-Disposition`。**未声明时 JS 拿到的是 `null` 而不是报错**，
表现为「下载文件名永远退回前端自拼名」——这类静默降级极难定位，改动 CORS 配置时勿删。
上述响应头为简略示例，完整跨域暴露清单（含 `X-Georef-Vectorize-*` 等业务头）以 `backend/app.py` 及 [`ai-image-georeference-reconstruction.md`](ai-image-georeference-reconstruction.md) §7 为准。

### 2.4 CORS 契约

主后端按 `CORS_ALLOWED_ORIGINS` 白名单回显**精确来源**（非 `*`），并允许凭据：

```
access-control-allow-origin: https://webgis.negiao.cn
access-control-allow-credentials: true
access-control-expose-headers: Content-Disposition, X-Georef-Aspect-Warning, X-Georef-Downscaled-Warning, Retry-After
```

> 前端 axios 实例**未**开启 `withCredentials`；登录态靠 `Authorization` 头传递，不依赖 Cookie。

---

## 3. 前端接入

```ts
// src/config/publicRuntime.ts
export const DOWNLOAD_SERVICE_BASE_URL: string = stripTrailingSlash(
    String(import.meta.env.VITE_DOWNLOAD_SERVICE_URL || '').trim() || BACKEND_BASE_URL,
);
```

```js
// src/api/download.ts
const USE_REMOTE_SERVICE =
    Boolean(DOWNLOAD_SERVICE_BASE_URL) && DOWNLOAD_SERVICE_BASE_URL !== BACKEND_BASE_URL;
const downloadAPI = USE_REMOTE_SERVICE ? axios.create({ baseURL: DOWNLOAD_SERVICE_BASE_URL, ... }) : backendAPI;
```

| 场景 | `VITE_DOWNLOAD_SERVICE_URL` | 行为 |
|---|---|---|
| 生产（HF / 线上） | 留空（`deploy/.env`） | 跟随 `VITE_BACKEND_URL=https://negiao-webgis.hf.space`，同源调用 `/api/download/*` |
| 本地开发 | 留空（`deploy/.env.local`） | 跟随 `VITE_BACKEND_URL=/`，同源相对路径 → vite proxy → `127.0.0.1:7860` |
| 未来独立节点（当前无） | 填绝对地址 | 走 `USE_REMOTE_SERVICE` 分支，独立 axios 实例（不携带主站登录态，需节点侧自行鉴权） |

> 历史行（已失效）：`https://gis.negiao.cn:8443` 曾作为独立下载节点，节点停用后该值会把请求导向错误端口，已在 `deploy/.env` / `.env.local` 中清空。

---

## 4. 实测结果（2026-10-26）

### 4.1 端口对比（关键）

| 端口 | 带 SNI 的域名访问 | 结论 |
|---|---|---|
| **443** | ❌ `000`（RST，6/6，约 0.3s 快速失败） | 被备案拦截，**不可用** |
| **8443** | ✅ `200`（3/3，约 0.65s） | **当前采用**，未触发拦截 |

证书：`CN = gis.negiao.cn`，有效期 2026-10-26 → 2027-01-24（Let's Encrypt 90 天，需留意续期）。

### 4.2 全链路（`https://gis.negiao.cn:8443`）

| 环节 | 结果 |
|---|---|
| `GET /estimate-tiles`（0.1°×0.05°，10m） | ✅ `{"status":"success","tile_count":24}` |
| `POST /tasks`（0.01°×0.01°，200m） | ✅ 返回 `task_id`，`tile_count=2`，TTL 1799s |
| `GET /tasks/{id}` 轮询 | ✅ `pending → downloading(5%→50%) → success(100%)` |
| `GET /tasks/{id}/file` | ✅ `200 image/tiff`，951 B，魔数 `II*\0` 为合法 GeoTIFF |
| 文件名头 | ✅ `content-disposition: attachment; filename*=UTF-8''v3628-verify_200m_10_26_11.tif` |
| `GET /tasks` / `POST /cancel` | ✅ 均 200 |
| CORS | ✅ 反射 `https://webgis.negiao.cn` + `allow-credentials: true` + `Expose-Headers` 正确 |
| 任务未完成时取文件 | ✅ `400` + JSON 错误体（前端已解析，见 §7 缺陷 2「已解决」） |

**耗时观察**：2 片瓦片走 `tile.openstreetmap.org` 上游耗时 **约 100 秒**（国内节点访问 OSM 慢）。
任务 TTL 仅 30 分钟，**下载上游必须选国内源**（高德 / 天地图），否则大批量任务会超时。

---

## 5. 端口选择：为什么是 8443

### 5.1 现象

`negiao.cn` **未做 ICP 备案**，DNS 托管在 Cloudflare（**仅 DNS，未开橙云代理**）。子域指向大陆服务器时：

```
https://gis.negiao.cn/          → 000（TLS RST，6/6）
http://gis.negiao.cn/           → 302 → dnspod.qcloud.com/static/webblock.html（<title>备案</title>）
https://gis.negiao.cn:8443/     → 200 ✅
```

### 5.2 根因：拦截在 **SNI / Host 层**，不是 DNS 层

DNS 只有一条 A 记录 `154.8.213.94`，域名与 IP 指向同一台机器；差异出在连接时的判定：

| 访问方式 | SNI / Host | 结果 |
|---|---|---|
| `https://gis.negiao.cn/…`（443） | SNI = `gis.negiao.cn` | ❌ `000`（6/6） |
| `https://154.8.213.94/…` + `Host: gis.negiao.cn` | **无 SNI** | ✅ `200`（3/3） |
| `http://…` + `Host: gis.negiao.cn`（域名或 IP 皆然） | Host 判定 | ❌ `302` webblock |
| **`https://gis.negiao.cn:8443/…`** | SNI = `gis.negiao.cn`，**非标端口** | ✅ `200`（3/3） |

**结论**：拦截按 **SNI（443）/ Host（80）** 判定，且**与来源地域无关**（从香港节点发起同样被拦）。
备案拦截只覆盖标准 Web 端口，**非标端口 8443 不触发**——这就是当前方案成立的原因。

### 5.3 ⚠️ Cloudflare 橙云不能替代 8443

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant CF as Cloudflare 边缘
    participant O as 源站 154.8.213.94:443
    B->>CF: TLS，SNI = gis.negiao.cn（落在 CF，不拦）
    CF->>O: TLS，SNI = gis.negiao.cn（**仍带原域名**）
    O-->>CF: RST
    CF-->>B: 522 / 525
```

CF 回源必须携带 `SNI = gis.negiao.cn`（免费/Pro 无 SNI Override），`--resolve` 实验已 3/3 复现失败；
`Flexible` 模式走 HTTP 回源，同样被 Host 层拦截。

> 附带事实：`vpn.negiao.cn` 解析到 Cloudflare 边缘 IP（`104.21.5.16` 等），SNI 落在 CF，
> 从未直达腾讯云入口，所以不受该拦截影响——但那是**另一套服务（瓦片纠偏）**，与下载节点无关。

### 5.4 长期方案（8443 是临时解）

| 方案 | 代价 | 说明 |
|---|---|---|
| **A. 完成 ICP 备案** | 1–3 周 | 根治；备案后 443 直连即可，无需非标端口 |
| **B. 下载服务并入香港 VPS** | 中 | 与 `vpn.negiao.cn` 同机或同域反代，SNI 落境外；需评估带宽与 GeoTIFF 拼装的 CPU/磁盘 |
| **C. 维持 8443** | 零 | 当前方案，但节点本身是**一个月免费资源**，到期必须迁移 |

---


## 6. 运维注意

1. **上游选型**：优先国内可达源（高德 `webrd0x.is.autonavi.com`、天地图）。OSM 在国内网络下单片可达数十秒，任务 TTL 只有 30 分钟，大批量下载容易超时。
2. **任务 TTL**：产物 30 分钟后失效（从最后活动时间起算，管理员面板可调）。前端若在过期后取文件会得到 4xx，需重新建任务（`useDownloadStore` 已有 `isExpired` 处理）。
3. **磁盘**：存储与清理都在主后端——`DOWNLOAD_OUTPUT_DIR` 落文件、`DOWNLOAD_TASK_DB_PATH` 落任务表，`task_scheduler` 每分钟清理终态超时任务并删除文件、同步释放进程内元数据缓存。
4. **配额**：走统一 API 配额池，提交时按估算瓦片数预扣、完成后按实际瓦片数多退少补，失败/取消全额退还。额度耗尽返回 **402**（`code=DOWNLOAD_QUOTA_INSUFFICIENT`），前端映射为 `isQuotaInsufficient`。
5. **CORS 白名单**：新增前端部署域名时须加入 `CORS_ALLOWED_ORIGINS`，否则浏览器侧直接失败（与瓦片代理的 `TILE_PROXY_ALLOWED_ORIGINS` 是两套独立配置）。
6. ~~**⚠️ 节点到期**~~：已失效——独立节点停用，能力回到主后端，不再有「节点到期即整体不可用」的单点。
7. ~~**证书续期**~~：已失效——`gis.negiao.cn` 不再参与下载链路。
8. **`VITE_DOWNLOAD_SERVICE_URL` 必须留空**：填任何已停用节点地址都会把请求导向错误端口；该 key 只保留给未来真正存在的独立节点。

---

## 7. 已知缺陷与待办

| # | 问题 | 影响 | 状态 |
|---|---|---|---|
| 1 | ~~域名备案拦截~~ | 已通过 **8443 非标端口**规避（§5） | ✅ 已解决；长期仍需备案或迁香港 |
| 2 | ~~远端路径的 **blob 错误体未解析**：`responseType: 'blob'` 请求失败时 `error.response.data` 是 Blob，`resp?.data?.detail` 取不到，错误信息退化~~ | （历史影响）配额/过期等错误提示不精确 | ✅ **已解决**：拦截器经 `readErrorPayload` 解析 Blob 错误体，并映射 `isQuotaExceeded` / `isQuotaInsufficient`（`download.ts:57-70`、`blobError.ts:57-76`） |
| 3 | ~~本地回退路径与本机后端返回结构不同：`backendAPI` 会解包 `{code,data}` 信封，远端路径直接取 `response.data`~~ | （历史影响） | ✅ **已解决**：`VITE_DOWNLOAD_SERVICE_URL` 留空后统一走 `backendAPI`，不再有双信封差异 |
| 4 | 节点 `allow-credentials: true` 但前端未开 `withCredentials` | 当前无状态接口无影响；引入会话后会失效 | 已记入本文档 §2.4 |
| 5 | **节点与证书均为临时资源**（服务器 1 个月、证书 90 天） | 到期即整体不可用，且无自动兜底 | 待迁移（§5.4） |
