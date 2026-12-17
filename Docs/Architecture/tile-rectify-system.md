# 瓦片纠偏系统（已迁出本仓库）
> 架构核对：2026-11-29 · V3.7.17（以当前代码为准；历史决策记录 `decisions/` 不改写；文中行号仅作导航，以符号名为准）。


日期：2026-09-15  
状态：**实现不在 WebGIS-Dev**。本页只保留业务说明与接入契约，供前端/运维对照。

## 1. 迁出结论

| 项 | 位置 |
|---|---|
| **开源实现** | 独立仓 `tile-proxy`（GCJ-02 / BD-09 ↔ WGS84 逐瓦片纠偏 + 直通代理） |
| **线上入口** | `https://vpn.negiao.cn/proxy/*`（Azure VPS，nginx → 127.0.0.1:9002）⚠️ 本地不可核验（属外部仓/运维配置） |
| **本仓库残留** | 仅 `backend/core/coord_transform.py` 纯坐标数学（无网络 IO，供 `location` 展示 GCJ） |
| **HF Space** | **禁止**挂载任何 `/proxy/*`、`/tiles/*` 中转（平台 Content Policy） |

```mermaid
flowchart LR
    FE["WebGIS 前端<br/>webgis.negiao.cn / HF / localhost"] -->|"VITE_TILE_PROXY_BASE_URL"| VPS["vpn.negiao.cn/proxy/*<br/>tile-proxy 服务 :9002 ⚠️"]
    VPS --> UP["高德 / 百度 / 腾讯 / 谷歌中国 等加偏上游瓦片<br/>（天地图直连，不经本代理）"]
    FE -->|"VITE_BACKEND_URL"| HF["negiao-webgis.hf.space<br/>业务 API（无瓦片中转）"]
```

## 2. 为什么需要纠偏（业务背景）

需要纠偏的不是「国内图源」这个集合整体，而是**采用加偏坐标系的那几家**：高德、腾讯、谷歌中国（GCJ-02）与百度（BD-09）。**天地图不在其中** —— 它发布 CGCS2000（经纬度，与 WGS84 差异在 1 m 量级），本仓库各天地图图源一律直连 `t{0-7}.tianditu.gov.cn` 并携带 `tk`，未经 `gcj2wgs` 代理。

| 坐标系 | 谁在用 | 与 WGS84 的关系 |
|---|---|---|
| WGS84 | GPS、OSM、Esri、前端双引擎统一工作空间 | 基准，无偏移 |
| CGCS2000 | 天地图全系（矢量/影像/注记/国界） | 与 WGS84 差异 < 1 m，工程上按 WGS84 直接使用，**无需纠偏** |
| GCJ-02（火星坐标） | 高德、腾讯、谷歌中国 | 国测局非线性偏移，城区可达数百米 |
| BD-09 | 百度全系 | GCJ-02 之上再加偏 |
| BD09MC（百度墨卡托） | 百度瓦片网格 | 独立投影 + 独立网格 |

> 代码对照：纠偏/代理 URL 现在由 `frontend/src/domains/common/basemap/definitions/resolveTileUrl.ts` 统一拼接（`CORRECTION_PROXY_SEGMENT` + `ctx.tileProxyBaseUrl`），图源只在 `domains/common/basemap/definitions/category-*.ts` 声明 `url` + `correction` + `proxy`，零引擎依赖；OL / Cesium 分别经 `ol/basemap/loaders/createOlSource.ts` 与 `cesium/constants/basemapProviderFactory.ts` 消费。走 `gcj2wgs` 段的是高德/谷歌中国/腾讯标注为 `correction:'gcj2wgs'` 的定义；走 `bd2wgs` 段的是百度 WGS 派生版；天地图定义只写 `{tiandituTk}` 占位符，不纠偏。历史 `basemapConfig.ts` / `group-1~4.ts` / `buildTiandituUrl` 已删除，详见 `basemap-catalog-redesign.md`。

把 GCJ/BD 瓦片按标准 XYZ 直接贴到 WGS84 画布会整城错位。纠偏服务在**服务端逐瓦片重采样**，输出与请求方网格对齐的 256×256 图，前端零改造。

## 3. 对外路由契约（VPS / 开源仓）

| 路由 | 含义 |
|---|---|
| `GET /proxy/gcj2wgs/{完整上游URL}` | GCJ 瓦片 → WGS84 对齐 |
| `GET /proxy/wgs2gcj/{完整上游URL}` | WGS84 → GCJ 对齐 |
| `GET /proxy/bd2wgs/{完整上游URL}` | BD-09 → WGS84（跨网格） |
| `GET /proxy/wgs2bd/{完整上游URL}` | WGS84 → BD-09 网格 |
| `GET /proxy/{host+path}` | 通用直通（浏览器兼容头 / Referer） |
| `GET /health` 或 `GET /tile-proxy/health` | 健康检查 |

CORS：`Access-Control-Allow-Origin: *`（任意前端源）。

前端拼接统一走 `frontend/src/config/publicRuntime.ts` 的 `tileProxyUrl`（通用 `/proxy/{host+path}`）；纠偏子路径（`/proxy/{gcj2wgs|wgs2gcj|bd2wgs|wgs2bd}/…`）不再提供独立 helper，V3.7.16 起定义层只存原始 URL + `correction` 声明，纠偏 URL 由 `common/basemap/definitions/resolveTileUrl.ts` 统一拼装。基址 `TILE_PROXY_BASE_URL` 取 `VITE_TILE_PROXY_BASE_URL || VITE_BACKEND_URL || 'http://localhost:7860'`，这是**代码默认**。生产环境使用的 `https://vpn.negiao.cn` 来自**部署配置** `deploy/.env` 的 `VITE_TILE_PROXY_BASE_URL`，不是代码内默认值。

## 4. 与本仓库的边界

| 仍在 WebGIS-Dev | 不在 WebGIS-Dev |
|---|---|
| 底图 UI / TOC / 双引擎加载 | `/proxy/*` 路由与纠偏管线 |
| `core/coord_transform.wgs2gcj`（点坐标） | 磁盘/内存瓦片缓存、SSRF 出站、httpx 抓取 |
| 前端 `VITE_TILE_PROXY_*` 配置 | 底图批量下载（download） |

## 5. 运维与开源

- **VPS 代码树**：`vpn.negiao.cn` 仓库 `src/backend/tile-proxy/`（push 经 post-receive 部署）⚠️ 本地不可核验（外部仓）
- **开源仓**：独立 `tile-proxy`（FastAPI + `domains/tiles`，可单独部署任意主机）⚠️ 本地不可核验（外部仓代码）
- **小内存护栏**：单 worker、内存缓存约 3000 条、磁盘缓存上限与按龄清理见开源仓 README ⚠️ 缓存条数本地不可核验（外部仓）

## 6. 历史

实现原在本仓 `backend/domains/tiles/`。因 HF 禁止 Space 上的第三方内容中转，于 2026-09-15 整包迁出；本仓库不再包含纠偏代理业务代码。
