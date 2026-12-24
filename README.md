<p align="center">
  <a href="./README.md">中文</a> | <a href="./Docs/README_EN.md">English</a>
</p>

<h1 align="center">NEGIAO's WebGIS</h1>

<p align="center">
  <strong>2D / 3D 全栈 WebGIS 平台</strong><br />
</p>

<p align="center">
  <a href="https://vuejs.org/"><img src="https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs" alt="Vue" /></a>
  <a href="https://openlayers.org/"><img src="https://img.shields.io/badge/OpenLayers-10.11-FFD700?logo=openlayers" alt="OpenLayers" /></a>
  <a href="https://cesium.com/"><img src="https://img.shields.io/badge/Cesium-1.146-64B5F6?logo=cesium" alt="Cesium" /></a>
  <a href="https://fastapi.tiangolo.com/"><img src="https://img.shields.io/badge/FastAPI-0.100+-009688?logo=fastapi" alt="FastAPI" /></a>
  <a href="https://pages.github.com/"><img src="https://img.shields.io/badge/Frontend-GitHub%20Pages-black?logo=github" alt="Frontend" /></a>
  <a href="https://huggingface.co/"><img src="https://img.shields.io/badge/Backend-Hugging%20Face-FFD21E?logo=huggingface" alt="Backend" /></a>
</p>

<p align="center">
  🚀 <strong>在线体验</strong>：<a href="https://webgis.negiao.cn"><strong>webgis.negiao.cn</strong></a> &nbsp;|&nbsp;
  🤖 <strong>AI 读库</strong>：<a href="https://deepwiki.com/NEGIAO/WebGIS-Dev">DeepWiki 项目解读</a> &nbsp;|&nbsp;
  📌 <a href="#-版本演进">查看版本演进</a>
</p>

---

## 🎯 项目简介

**NEGIAO's WebGIS** 是前后端分离的双引擎GIS平台（当前版本 V3.7.47）：同一份数据在 OpenLayers 2D 与 Cesium 3D 间切换联动。

<details>
<summary><strong>项目详解</strong> — <sub>定位 · 特色 · 技术栈 · 模块全景 · 文档说明</sub></summary>

**定位**：2D / 3D 双引擎同源视图平台——图层树、数据导入、账号体系与 AI 命令总线在两域共享。前端托管 GitHub Pages，后端以 Docker 部署于 Hugging Face Spaces，通过 REST API 通信。

**特色**

| | |
|:---|:---|
| **AI 影像地理重建** | 导出标准画幅瓦片 PNG 供外部 AI 超分重建、要素提取、变化检测或目标识别，一键回注 WGS84/EPSG:3857 坐标与 RGBA 透明通道为 GeoTIFF，直入 2D/3D 地图参与量测与分析 |
| **多坐标系支持** | 本地离线解析 EPSG / URN / WKT1 / WKT2 / ESRI PRJ / `+proj=`（不依赖外网 epsg.io）；自动识别 CGCS2000 / 西安 80 / 北京 54 / UTM 南北半球 / HK80 / TWD97 并提示七参数基准风险；非原生 CRS 导入前遮罩确认——矢量前端 proj4 重投影、GeoTIFF 走后端 rasterio 精确重投影（含 Helmert 基准转换与色表/掩膜保留） |
| **双引擎同源切换** | 视图状态双向同步，URL 分享可还原 |
| **非标准瓦片纠偏** | GCJ-02 / BD-09 逐瓦片重采样到 WGS-84，双引擎零改造 |
| **三源建筑白模抓取** | 腾讯 / 高德 / 天地图共用解码链路，自动入库 TOC |
| **AI 对话式控图** | 三种 Key 模式 + function calling + 双引擎命令适配器 |
| **底图与分析** | 285 底图预设、9 类绘制、8 空间算子、三维特效与航线规划 |

**技术栈**

| 层 | 选型 |
|---|---|
| 前端 | Vue 3.5 + Vite 8.3 + Pinia 4.1 + Vue Router 5.4（全量 TS 严格模式） |
| 二维 / 三维 | OpenLayers 10.11 / Cesium 1.146 + Three.js 0.186 |
| 后端 | FastAPI（Python 3.12）+ Shapely 2.x + SQLite 缓存 + SSE |
| 部署 | 前端 GitHub Pages / Cloudflare / Vercel；后端 Hugging Face Docker |
| 质量 | ESLint · `vue-tsc --noEmit` · 结构树与配置门禁 · CodeQL |

**模块全景**（按引擎域）

| 域 | 模块 |
|:---|:---|
| Cesium 专有 | 场景导航 · 大气光照 · 体积云 · 风场 · 流体淹没 · 浅水叠加 · 人物漫游 · 面状航线 · 航线飞行 · 三维分析 |
| OpenLayers 专有 | 绘制测量 · 空间分析 · 路径规划 · 地名检索 · 底图 · 行政区划 · URL 状态 · 启动编排 |
| 公共域 | 图层树 · 数据导入 · AI 对话 · 罗盘 · 天气 · 用户账号 · 命令总线 · 侧栏外壳 |

侧栏标签页共 8 个（懒加载）：新闻热榜 / 工具箱 / 驾车规划 / 公交规划 / 风水罗盘 / 建筑抓取 / 天气 / AI 助手。

> 本 README 只做门户与索引。完整文档见 [`Docs/Guide/`](Docs/Guide/) 与 [`Docs/Architecture/`](Docs/Architecture/)（后者用 Mermaid 描述模块关系与数据流）。
>
> AI Agent 协作开发前请参考 [`AGENTS.md`](AGENTS.md) 与 [`Docs/Force_command.md`](Docs/Force_command.md)（含红线与验收门禁）。

</details>

---

## 🖼️ 功能预览

<div align="center">

| **🗺️ 底图卷帘对比** | **🧭 罗盘寻龙点穴** |
| :---: | :---: |
| <a href="https://github.com/user-attachments/assets/c8cb6f16-04e0-4b9a-983f-22538e0bd65a"><img src="https://github.com/user-attachments/assets/c8cb6f16-04e0-4b9a-983f-22538e0bd65a" width="400" /></a> | <a href="https://github.com/user-attachments/assets/acbb5a56-bff7-44c3-848b-dbe178c52301"><img src="https://github.com/user-attachments/assets/acbb5a56-bff7-44c3-848b-dbe178c52301" width="400" /></a> |
| **📐 二维数据管理** | **☁️ 三维漫游云景** |
| <a href="https://github.com/user-attachments/assets/da18b733-8979-4beb-9ac6-c07423b86ba2"><img src="https://github.com/user-attachments/assets/da18b733-8979-4beb-9ac6-c07423b86ba2" width="400" /></a> | <a href="https://github.com/user-attachments/assets/7bedba67-d965-4640-ac32-f5d75630e434"><img src="https://github.com/user-attachments/assets/7bedba67-d965-4640-ac32-f5d75630e434" width="400" /></a> |
| **🤖 智能助手交互** | **🌊 动态淹没分析** |
| <a href="https://github.com/user-attachments/assets/b79777bb-6227-4375-898a-d3a612888294"><img src="https://github.com/user-attachments/assets/b79777bb-6227-4375-898a-d3a612888294" width="400" /></a> | <a href="https://github.com/user-attachments/assets/e26761db-8f91-4f05-90f2-106b28223ab5"><img src="https://github.com/user-attachments/assets/e26761db-8f91-4f05-90f2-106b28223ab5" width="400" /></a> |
| **🏢 建筑白模抓取** | **✨ AI 影像地理重建** |
| <a href="https://github.com/user-attachments/assets/b823dd99-1f51-46a2-821c-7778e2b008e6"><img src="https://github.com/user-attachments/assets/b823dd99-1f51-46a2-821c-7778e2b008e6" width="400" alt="建筑白模抓取演示" /></a> | <a href="./frontend/public/images/georef-ai-preview.webp"><img src="./frontend/public/images/georef-ai-preview.webp" width="400" alt="AI 影像地理重建效果演示" /></a> |

<sub>✨ **AI 影像地理重建**：打通普通 PNG/JPG 与 GIS 坐标数据的最后一步——下图为 AI 超分辨率重建后一键还原 GeoTIFF 坐标并叠加底图的效果，同一工作流亦可用于 AI 要素提取、变化检测与目标识别。</sub>

</div>

---

## 🧭 按意图导航

| 我想… | 去这里 |
|:---|:---|
| **体验** | [在线演示](https://webgis.negiao.cn) · [DeepWiki](https://deepwiki.com/NEGIAO/WebGIS-Dev) |
| **本地跑起来** | [快速开始](#-快速开始) · [配置指南](Docs/Guide/configuration.md) · [OAuth 部署](Docs/Guide/oauth-deployment.md) · [FAQ](Docs/Guide/faq.md) |
| **理解架构** | [系统总览](Docs/Architecture/system-architecture.md) · [双引擎](Docs/Architecture/ol-cesium-dual-engine.md) · [CI/CD](Docs/Architecture/cicd-pipeline.md) · [部署与域名](Docs/Architecture/deployment-relationship.md) · [三层配置](Docs/Architecture/configuration-three-tier.md) · [全部](Docs/Architecture/) |
| **接手开发** | [Force_command](Docs/Force_command.md) · [交接](Docs/Guide/handover.md) · [开发约定](Docs/Guide/dev-conventions.md) · [开发指南](Docs/Guide/dev-guide.md) · [开发记录](Docs/LLM_record/) |
| **查功能实现** | [底图源](Docs/Architecture/basemap-source-system.md) · [数据导入](Docs/Architecture/multi-format-data-import.md) · [多坐标系解析与规范化](Docs/Architecture/multi-crs-parsing-and-normalization.md) · [空间分析](Docs/Architecture/spatial-analysis-backend.md) · [Agent 能力](Docs/Architecture/agent-capability-system.md) · [账号与配额](Docs/Architecture/account-system-ai-quota.md) |
| **查代码位置** | [目录总览](Docs/Guide/project-structure.md) · [前端树](Docs/Guide/frontend-structure.md) · [后端树](Docs/Guide/backend-structure.md) |
| **追溯历史** | [版本演进](#-版本演进) · [CHANGELOG](Docs/Guide/CHANGELOG.md) · [方案与待办](Docs/TODO/README.md) · [历史决策](Docs/Architecture/decisions/) |
| **演示与样例** | [Docs/Demo](Docs/Demo/README.md) |

---

## 🚀 快速开始

**环境**：Node.js 20 LTS+ · npm 10+ · Docker Desktop（仅全栈联调需要）。后端固定 Python 3.12 容器内运行，不支持裸 `uvicorn`。

**一键启动（Windows）**：双击 `LocalDev.bat` → 前端 http://localhost:5173 · API 文档 http://localhost:7860/docs。默认管理员 `admin` / `123456`（仅开发环境，生产须配置 `SUPER_USER`）。

<details>
<summary><strong>手动启动 / 双轨部署 / 本地开发镜像</strong> — <sub>前端 · Docker 单容器 · 生产双轨</sub></summary>

```bash
# 前端本地开发
cd frontend && npm install && npm run dev        # → http://localhost:5173

# 本地调试双端口（api :7860 + web :5173，真 HMR）
docker compose -f deploy/docker-compose.yml up -d --build
# → 前端 http://localhost:5173 · API 文档 http://localhost:7860/docs

# 生产仿真（单容器 nginx + FastAPI，与 HF 同构）
docker compose -f deploy/docker-compose.yml --profile prod up -d --build
# → http://localhost:8080 （API 文档 /docs）

# 生产双轨：push main 后 CI 自动部署前端静态轨；全栈轨组装镜像推送 HF Space
# 手动等价：docker build -t negiao/webgis -f deploy/Dockerfile .
```

镜像：`negiao/webgis:latest`（compose 引用；需与源码一致请本地 `--build`）。

</details>

<details>
<summary><strong>配置：双 env 文件 + 三层密钥</strong> — <sub>L1 环境变量 · L2 后台面板 · L3 Secrets</sub></summary>

| 文件 | git 状态 | 用途 | `APP_ENV` |
|---|:---:|---|---|
| `deploy/.env` | 追踪 | 生产基线 | `production` |
| `deploy/.env.local` | 追踪 | 本地开发覆盖 | `development` |
| `deploy/.env.example` | 追踪 | 全集 key 目录（不写真值） | — |

| 层 | 放哪里 | 做什么 |
|:---:|---|---|
| L1 | `deploy/.env` / `.env.local` | URL、端口、前端 `VITE_*`、公开服务端点 |
| L2 | 管理员面板 + 数据库 | 地图 token、Agent/LLM Key 与参数、底图、公告 |
| L3 | Hugging Face Secrets | `SUPER_USER`、OAuth secret、SMTP 密码、Supabase Key |

详见 [配置指南](Docs/Guide/configuration.md) 与 [三层配置架构](Docs/Architecture/configuration-three-tier.md)。

</details>

<details>
<summary><strong>已知限制与当前状态</strong> — <sub>与文档表述可能存在偏差的部分</sub></summary>

| 项目 | 状态 | 说明 |
|---|---|---|
| 在线底图导出（GeoTIFF） | 主后端可用 | V3.7.28 起 `/api/download/*` 回主后端，前端基址跟随 `VITE_BACKEND_URL`（本地同源 / 线上 HF URL）；本地合成管线（非中转），路由由 `app.py` 无条件挂载，见 [download-service.md](Docs/Architecture/download-service.md) |
| 瓦片纠偏（BD-09 / GCJ-02） | 已迁出本仓，能力在线 | 迁至独立仓 `tile-proxy`；HF Space 政策禁止 `/proxy/*`，见 [tile-rectify-system.md](Docs/Architecture/tile-rectify-system.md) |
| 新闻热榜 `cls`（财联社） | 上游恒定 504 | 该标签页为空；其余 21 个平台正常 |
| 新闻 / 瓦片直连 | 国内间歇不可达 | 实际主通道为 `vpn.negiao.cn` 代理 |
| `frontend/package.json` 版本号 | 未维护 | 字段值 `2.0.0`，真实版本以 README / CHANGELOG 为准 |
| 单元测试 | 覆盖有限 | 后端 33 个 unittest 文件（`uv run pytest` 404 项通过）；前端 Vitest 97 个测试文件 744 项通过；门禁另含 ESLint + `vue-tsc --noEmit` |
| `engines` 字段 | 未声明 | Node 版本靠文档约定（20 LTS） |

</details>

---

## ⚠️ 建筑抓取合规声明

<details>
<summary><strong>数据来源与使用边界（必读）</strong> — <sub>腾讯 / 高德 / 天地图三类瓦片服务</sub></summary>

| 界面标签 | 真实来源 | 实现程度 |
|---|---|---|
| 腾讯 | 腾讯地图（腾讯位置服务） | 仅建筑层级（CE）抓取解析 |
| 高德 | 高德开放平台 | 仅建筑层级（CE）抓取解析 |
| 天地图 | 国家地理信息公共服务平台 | 全量解析，12 类图层可选 |

- 仅允许在你已获得官方授权的场景下使用；严禁绕过权限、规避访问控制、破解或其他未授权技术手段；
- 严禁批量采集、离线库化、二次分发或用于未授权商用；
- 使用者必须自行遵守数据源服务条款、当地法律法规及平台政策；
- 项目默认提供范围 / 频率控制与前端合规确认提示，最终合规责任在使用者。

</details>

---

## 📜 版本演进

> 完整历史见 [CHANGELOG.md](Docs/Guide/CHANGELOG.md)，本表只保留最近 3 条。

| 版本 | 日期 | 概要 |
|---|---|---|
| **V3.7.47** | 2026-12-24 | 暂存区整批整合为唯一版本：完成全栈深度体检（安全/认证/限流/配额/SQLite 索引与写穿缓存、GLB/CRS/GeoTIFF 安全上限、Hexbin 密铺与 RFC 7946 环序、Agent 流式解析与连接池、OL `wmts`/`xyz` 原点与 `styleGroup` 全链路、Cesium 跨域解耦/Wind2D/高程网格/Worker 池/`suspendEvents` 批处理、清理 11 个死文件及冗余依赖、`hardcoded_hex` 基线 503→435）；IP/GPS 自动定位改为非阻塞 3 秒确认移动并自动注册进 TOC「定位图层」；单波段栅格新增 14 色带 SSOT 与 TOC 即时切换（锁眼历史影像默认黑白、修复单条件 `any`/`all` 白屏）；Shapefile DBF 中文乱码（LDID/`CP936`/GBK 回退）修复；TOC「分类与规则」重设计（纯函数色带与唯一值/分位数/等间距/Jenks 分级）及规则列表错位修复；新增高德旧版电子底图 `style=7`（GCJ 直连 / WGS 代理）并收录常用推荐；同步放开本地 Git/仓外 worktree 规范（仅禁 `git push`）；本批 Code Review 全量修复 `admin.py` 删除 `sessions` `KeyError`、`statistics.py` 分页 COUNT 失配与 `SupabaseClient` 泄漏、`ip_geo` singleflight 取消挂死、`agent.ts` SSE 中止/超时与 402 契约对齐、`useUserLocation` 纠偏与实例作用域、`webglRasterRenderer` 常量波段/alpha 归零、`nonGeorefTiffLayer` 卸载泄漏与 `dataSourceLifecycle` 重复释放等 P0/P1/P2 问题。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
| **V3.7.46** | 2026-12-24 | 暂存区整批整合为唯一版本：邮箱注册/OAuth 头像自动解析与统一优先级收口（纯数字 QQ 直链 > OAuth Provider > Gravatar 带缓存短超时探测 > 随机 12 套预设，支持显式同步接口、启动迁移回填与三级 `@error` 回退）；河南大学 `China_Blender` ArcGIS Token 迁移至 L2 动态密钥池（`henu_arcgis_token`，前后端容灾轮换与管理面板维护）；修复 2D OL 绘制大半径圆（>128m）因米制半径传入 `pointRadius` 触发的整图白屏与选中高亮崩溃；完成前后端深度体检修复（Google `email_verified` 严格布尔解析与 `iss` 校验、瓦片模板 SSRF 防绕过与字面量渲染、注册验证码绑定与消费、下载取消归属校验与 GDAL 异步/临时文件清理、SSE 票据与广播串行化、Agent 流式错误处理与断连计费、Cesium 底图切换器竞态与鼠标合帧、运行时 Token 缓存与首屏包瘦身 −62 kB、UI 硬编码色值基线 606→503）；清理 6 个无引用前端死文件并同步结构与架构文档，`axios` 升级至 `^1.22.0`；本批 Code Review 另修复 `GeorefStudio` 估算 `finally` 竞态、`nonGeorefTiffLayer` ObjectURL 泄漏、`sync_email_avatar` `not_found` 二级兜底字段缺失及 `local_tiles_preset` 注释漂移。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
| **V3.7.45** | 2026-12-23 | 暂存区整批整合为唯一版本：底图下载非 200 状态码精确识别、不可重试错误快速熔断、日志脱敏与全额退还配额；前后端全链路性能优化（空间重投影批量向量化、方形/六边形聚合加速、渔网直出 GeoJSON、CRS LRU 缓存、面状航线可见图缓存、属性拍平/裁剪/样式解析热路径优化，`basemapPresets.ts` 迁入 `definitions/`）；AI 对话全栈升级（共享长连接池、端点探测与模型列表缓存、单趟结构化 SSE、`ReadTimeout` 防整轮重试、`: connected` 首帧刷新、`ChatSessionDrawer` 多会话抽屉、双击 toast 确认与 Hero 居中胶囊恢复、Markdown 代码复制修复）；`UiDialog` / `UiConfirmHost` 视觉升级并新增落地页 MOTE 3D 星球沙盒入口；SQLite 存活探测改查 `sqlite_master`、`pyproject.toml` 拆分 `dev` 组并同步 `Dockerfile --no-dev`；本批 Code Review 另修复 `_collect_xy_recursive` 非数值坐标隔离、方形网格对称上界 1-ULP 修正、`use_default_ai` 模型不污染平台缓存与过期文档引用。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
---

## 📊 项目数据

<!-- 51.la 实时访问指标（不含镜像与 API 调用），由 CF Worker /api/51la 解析，边缘缓存 300s。 -->

<table align="center">
  <tr>
    <td align="center"><sub>最近活跃</sub></td>
    <td align="center"><sub>今日访客</sub></td>
    <td align="center"><sub>今日访问量</sub></td>
    <td align="center"><sub>昨日访客</sub></td>
    <td align="center"><sub>昨日访问量</sub></td>
    <td align="center"><sub>本月访问量</sub></td>
    <td align="center"><sub>总访问量</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.activeRecent&label=&color=4caf50&style=flat-square" alt="最近活跃" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.todayUsers&label=&color=4caf50&style=flat-square" alt="今日访客" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.todayPv&label=&color=4caf50&style=flat-square" alt="今日访问量" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.yesterdayUsers&label=&color=4caf50&style=flat-square" alt="昨日访客" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.yesterdayPv&label=&color=4caf50&style=flat-square" alt="昨日访问量" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.monthPv&label=&color=4caf50&style=flat-square" alt="本月访问量" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.totalPv&label=&color=4caf50&style=flat-square" alt="总访问量" /></td>
  </tr>
</table>

<p align="center">
  <sub><b>数据统计时间</b></sub>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.updatedAt&label=&color=9e9e9e&style=flat-square" alt="数据统计时间" />
</p>

<p align="center">
  📊 <a href="https://v6.51.la/s/mgk5Bj40SftrO77">查看 51.la 完整统计报表（异常 / 性能 / 外链 / 实时访问）</a>
</p>

<p align="center">
  <img src="https://visitor-badge.laobi.icu/badge?page_id=negiao.webgis&left_text=README%20Views" alt="Views" />
  <img src="https://img.shields.io/github/last-commit/negiao/webgis-dev" alt="Last Commit" />
  <a href="https://github.com/NEGIAO/WebGIS-Dev/stargazers"><img src="https://img.shields.io/github/stars/NEGIAO/WebGIS-Dev?logo=github" alt="GitHub Stars" /></a>
  <a href="https://github.com/NEGIAO/WebGIS-Dev/forks"><img src="https://img.shields.io/github/forks/NEGIAO/WebGIS-Dev?logo=github" alt="GitHub Forks" /></a>
</p>

<p align="center">
<a href="https://www.star-history.com/?repos=NEGIAO%2FWebGIS-Dev&type=timeline&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=NEGIAO/WebGIS-Dev&type=timeline&theme=dark&legend=top-left&sealed_token=B5ReoH7FL9EMbjs7rJJ3APlIoYZwGKo3g2gC_4_0LxIrQ--e5uhUrYXR7UEBcnb3CU48BAX9--IyzI-TxTszy8HrMJ3oVSVvfowMjrMOxY8n477EUd4_Ip6F8EMaHsKX6H5b1JjudmBoRUn3HxJ1R6zxt3lO1CKGidFnlqFb2W_TXYy_sTk3AS3rn8v8" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=NEGIAO/WebGIS-Dev&type=timeline&legend=top-left&sealed_token=B5ReoH7FL9EMbjs7rJJ3APlIoYZwGKo3g2gC_4_0LxIrQ--e5uhUrYXR7UEBcnb3CU48BAX9--IyzI-TxTszy8HrMJ3oVSVvfowMjrMOxY8n477EUd4_Ip6F8EMaHsKX6H5b1JjudmBoRUn3HxJ1R6zxt3lO1CKGidFnlqFb2W_TXYy_sTk3AS3rn8v8" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=NEGIAO/WebGIS-Dev&type=timeline&legend=top-left&sealed_token=B5ReoH7FL9EMbjs7rJJ3APlIoYZwGKo3g2gC_4_0LxIrQ--e5uhUrYXR7UEBcnb3CU48BAX9--IyzI-TxTszy8HrMJ3oVSVvfowMjrMOxY8n477EUd4_Ip6F8EMaHsKX6H5b1JjudmBoRUn3HxJ1R6zxt3lO1CKGidFnlqFb2W_TXYy_sTk3AS3rn8v8" />
 </picture>
</a>
</p>

---

## 📄 许可证与作者

<div align="center">

[MIT License](LICENSE) — 可自由使用、修改、分发。公开环境部署请通过 [GitHub Issue](https://github.com/NEGIAO/WebGIS-Dev/issues) 或 yaonaigao@gmail.com 告知作者。

**NEGIAO** — [GitHub](https://github.com/NEGIAO) · [个人主页](https://www.negiao.cn) · [DeepWiki](https://deepwiki.com/NEGIAO/WebGIS-Dev)

| 源代码 | 前端部署 | 后端部署 |
|:---:|:---:|:---:|
| [GitHub](https://github.com/NEGIAO/WebGIS-Dev) | [webgis.negiao.cn](https://webgis.negiao.cn) | [Hugging Face](https://huggingface.co/spaces/NEGIAO/WebGIS) |

<sub>V3.7.47 · 开发中 · 最后更新 2026-12-24</sub>

</div>
