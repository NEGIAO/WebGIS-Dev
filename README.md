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

**NEGIAO's WebGIS** 是前后端分离的双引擎GIS平台（当前版本 V3.7.65）：同一份数据在 OpenLayers 2D 与 Cesium 3D 间切换联动。

<details>
<summary><strong>项目详解</strong> — <sub>定位 · 特色 · 技术栈 · 模块全景 · 文档说明</sub></summary>

**定位**：2D / 3D 双引擎同源视图平台——图层树、数据导入、账号体系与 AI 命令总线在两域共享。前端托管 GitHub Pages，后端以 Docker 部署于 Hugging Face Spaces，通过 REST API 通信。

**特色**

| | |
|:---|:---|
| **AI 影像地理重建** | 打通普通影像与 GIS 数据的完整闭环：导出标准画幅瓦片 PNG 交由外部 AI 超分重建、要素提取、变化检测或 3D 生成，一键回注 GeoTIFF / 2D 矢量 / 3D 模型坐标，并支持将 GeoTIFF 与 AI 分类/透明图直接矢量化为 RFC 7946 GeoJSON，自动分色回流 2D/3D 地图与 TOC 参与量测分析（[直达面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG) · [完整案例 Demo](Docs/Guide/georef-ai-cropland-demo.md)） |
| **多坐标系支持** | 本地离线解析 EPSG / URN / WKT1 / WKT2 / ESRI PRJ / `+proj=`（不依赖外网 epsg.io）；自动识别 CGCS2000 / 西安 80 / 北京 54 / UTM 南北半球 / HK80 / TWD97 并提示七参数基准风险；非原生 CRS 导入前遮罩确认——矢量前端 proj4 重投影、GeoTIFF 走后端 rasterio 精确重投影（含 Helmert 基准转换与色表/掩膜保留）（[直达图层管理](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.Uxg)） |
| **双引擎同源切换** | 视图状态双向同步，URL 分享可还原（[进入三维视图](https://webgis.negiao.cn/#/home?view=cesium&lng=114.302000&lat=34.814600&z=4000.00&l=3)） |
| **非标准瓦片纠偏** | GCJ-02 / BD-09 逐瓦片重采样到 WGS-84，双引擎零改造（[直达图层管理](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.Uxg)） |
| **三源建筑白模抓取** | 腾讯 / 高德 / 天地图共用解码链路，自动入库 TOC（[直达建筑抓取面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.PQ)） |
| **AI 对话式控图** | 三种 Key 模式 + function calling + 双引擎命令适配器（[直达 AI 助手](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.1)） |
| **双源全功能路径规划与动画演示** | 统一驾车 / 公交 / 步行 / 骑行面板，全面接入高德（后端代理）与天地图双源 API（驾车 11 种多方案偏好、途经点 ≤16、避让区 ≤32、车牌限行、车型/轮渡、实时路况、公交位掩码/夜班车/出发时刻、骑行 v4）；候选方案智能消歧、严格零直线兜底；2D/3D 统一符号系统实时渲染起终点/途经点/红斜线避让区叠加层，并内置彩色 SVG 交通工具图标沿路线自动转向的逐步平滑动画演示（支持倍速 / 暂停 / 视图自动跟随）（[直达面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.CUu) · [架构说明](Docs/Architecture/route-planning.md)） |
| **底图与分析** | 285 底图预设、9 类绘制、8 空间算子与三维特效（[空间分析](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.iIDD) · [三维模块](https://webgis.negiao.cn/#/home?view=cesium&lng=114.302000&lat=34.814600&z=4000.00&l=3&ui=1.tZKWbQ70)） |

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

侧栏标签页共 8 个（懒加载）：新闻热榜 / 工具箱 / 路线规划（驾车·公交·步行·骑行） / 风水罗盘 / 建筑抓取 / 天气 / AI 影像重建 / AI 助手。

> 本 README 只做门户与索引。完整文档见 [`Docs/Guide/`](Docs/Guide/) 与 [`Docs/Architecture/`](Docs/Architecture/)（后者用 Mermaid 描述模块关系与数据流）。
>
> AI Agent 协作开发前请参考 [`AGENTS.md`](AGENTS.md) 与 [`Docs/Force_command.md`](Docs/Force_command.md)（含红线与验收门禁）。

</details>

---

## 🖼️ 功能预览

<div align="center">

| **[🗺️ 底图卷帘对比](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.Uxg)** | **[🧭 罗盘寻龙点穴](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.U7)** |
| :---: | :---: |
| <a href="https://github.com/user-attachments/assets/c8cb6f16-04e0-4b9a-983f-22538e0bd65a"><img src="https://github.com/user-attachments/assets/c8cb6f16-04e0-4b9a-983f-22538e0bd65a" width="400" /></a> | <a href="https://github.com/user-attachments/assets/acbb5a56-bff7-44c3-848b-dbe178c52301"><img src="https://github.com/user-attachments/assets/acbb5a56-bff7-44c3-848b-dbe178c52301" width="400" /></a> |
| **[📐 二维数据管理](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.Uxg)** | **[☁️ 三维漫游云景](https://webgis.negiao.cn/#/home?view=cesium&lng=114.302000&lat=34.814600&z=4000.00&l=3&ui=1.unSZJBZn1)** |
| <a href="https://github.com/user-attachments/assets/da18b733-8979-4beb-9ac6-c07423b86ba2"><img src="https://github.com/user-attachments/assets/da18b733-8979-4beb-9ac6-c07423b86ba2" width="400" /></a> | <a href="https://github.com/user-attachments/assets/7bedba67-d965-4640-ac32-f5d75630e434"><img src="https://github.com/user-attachments/assets/7bedba67-d965-4640-ac32-f5d75630e434" width="400" /></a> |
| **[🤖 智能助手交互](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.1)** | **[🌊 动态淹没分析](https://webgis.negiao.cn/#/home?view=cesium&lng=114.302000&lat=34.814600&z=4000.00&l=3&ui=1.gzBN9gCnh)** |
| <a href="https://github.com/user-attachments/assets/b79777bb-6227-4375-898a-d3a612888294"><img src="https://github.com/user-attachments/assets/b79777bb-6227-4375-898a-d3a612888294" width="400" /></a> | <a href="https://github.com/user-attachments/assets/e26761db-8f91-4f05-90f2-106b28223ab5"><img src="https://github.com/user-attachments/assets/e26761db-8f91-4f05-90f2-106b28223ab5" width="400" /></a> |
| **[🏢 建筑白模抓取](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.PQ)** | **[✨ AI 影像地理重建](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG)** |
| <a href="https://github.com/user-attachments/assets/b823dd99-1f51-46a2-821c-7778e2b008e6"><img src="https://github.com/user-attachments/assets/b823dd99-1f51-46a2-821c-7778e2b008e6" width="400" alt="建筑白模抓取演示" /></a> | <a href="./frontend/public/images/georef-ai-preview.webp"><img src="./frontend/public/images/georef-ai-preview.webp" width="400" alt="AI 影像地理重建效果演示" /></a> |

<sub>✨ **AI 影像地理重建**：打通普通影像与 GIS 数据的完整闭环——导出标准画幅瓦片交由外部 AI 加工，一键回注 GeoTIFF / 2D 矢量 / 3D 模型坐标，更支持将 GeoTIFF 与 AI 分类/透明图直接矢量化为 RFC 7946 GeoJSON 并自动分色加载到地图与 TOC。 👉 [一键直达面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG) · [查看完整耕地地块提取案例 Demo（含四阶段对比图与原始数据）](Docs/Guide/georef-ai-cropland-demo.md) · [观看教程视频](https://meeting.tencent.com/crm/NQ8R4yyp1a)</sub>

</div>

---

## 🧭 按意图导航

| 我想… | 去这里 |
|:---|:---|
| **体验** | [在线演示](https://webgis.negiao.cn) · [DeepWiki](https://deepwiki.com/NEGIAO/WebGIS-Dev) |
| **本地跑起来** | [快速开始](#-快速开始) · [配置指南](Docs/Guide/configuration.md) · [OAuth 部署](Docs/Guide/oauth-deployment.md) · [FAQ](Docs/Guide/faq.md) |
| **理解架构** | [系统总览](Docs/Architecture/system-architecture.md) · [双引擎](Docs/Architecture/ol-cesium-dual-engine.md) · [CI/CD](Docs/Architecture/cicd-pipeline.md) · [部署与域名](Docs/Architecture/deployment-relationship.md) · [三层配置](Docs/Architecture/configuration-three-tier.md) · [全部](Docs/Architecture/) |
| **接手开发** | [Force_command](Docs/Force_command.md) · [交接](Docs/Guide/handover.md) · [开发约定](Docs/Guide/dev-conventions.md) · [开发指南](Docs/Guide/dev-guide.md) · [开发记录](Docs/LLM_record/) |
| **查功能实现** | [底图源](Docs/Architecture/basemap-source-system.md) · [数据导入](Docs/Architecture/multi-format-data-import.md) · [多坐标系解析与规范化](Docs/Architecture/multi-crs-parsing-and-normalization.md) · [路径规划](Docs/Architecture/route-planning.md) · [空间分析](Docs/Architecture/spatial-analysis-backend.md) · [Agent 能力](Docs/Architecture/agent-capability-system.md) · [账号与配额](Docs/Architecture/account-system-ai-quota.md) |
| **查代码位置** | [目录总览](Docs/Guide/project-structure.md) · [前端树](Docs/Guide/frontend-structure.md) · [后端树](Docs/Guide/backend-structure.md) |
| **追溯历史** | [版本演进](#-版本演进) · [CHANGELOG](Docs/Guide/CHANGELOG.md) · [方案与待办](Docs/TODO/README.md) · [历史决策](Docs/Architecture/decisions/) |
| **演示与样例** | [一键打开 AI 重建面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG) · [AI 影像重建案例 Demo](Docs/Guide/georef-ai-cropland-demo.md) · [教程视频](https://meeting.tencent.com/crm/NQ8R4yyp1a) · [Docs/Demo](Docs/Demo/README.md) |

---

## 🚀 快速开始

**环境**：Node.js 24.x（`frontend/.nvmrc` / `engines.node ">=24 <25"`）· npm 11+（`packageManager` 记录 `npm@11.18.0`）· Docker Desktop（仅全栈联调需要）。后端固定 Python 3.12 容器内运行，不支持裸 `uvicorn`。

**一键启动（Windows）**：双击 `LocalDev.bat` → 前端 http://localhost:5173 · API 文档 http://localhost:7860/docs。默认管理员 `admin` / `123456`（仅开发环境，生产须配置 `SUPER_USER`）。

<details>
<summary><strong>手动启动 / 双轨部署 / 本地开发镜像</strong> — <sub>前端 · Docker 单容器 · 生产双轨</sub></summary>

```bash
# 前端本地开发
cd frontend && npm ci && npm run dev        # → http://localhost:5173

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
| **V3.7.65** | 2026-12-31 | AI 影像重建通用生图 API 与一键全流程异步流水线（含 40min 断点续跑）、Agent Skill 对话式重建与快捷入口、GeoTIFF 无损 `.tif` 导出闭环、全链路超时加倍对齐、统一遮罩弹层 `overlayDialog` 重构与四路代码审查集中修复：后端新增 `ai_generate_{config,engine,router}.py`（兼容 `openai_edits`/`openai_chat`/`openai_generations`/`gemini`/`generic_multipart`，支持平台/自定义双通道隔离、免登录游客额度计费与管理员配置）与 `pipeline_{checkpoint,engine,router}.py`（`prepare→generate→restore→vectorize` 异步调度、40min 用户隔离磁盘检查点零凭证落盘、逐段续跑零重复扣费），默认超时与暂存 TTL 整体 ×2（`GEOREF_AI_GENERATE_TIMEOUT_SECONDS=360`、`AGENT_TIMEOUT_SECONDS=90`、`STAGED_TTL_SECONDS=2400`）；前端新增 `GeorefOneClickWorkbench`/`GeorefPipelineProgress`/`GeorefAiGenerateWorkbench` 双模式三步引导 UI、`georefSkill`/`georefSkillExecutor` Agent Skill（`inspect`/`run`/`resume`/`export_layer_tif`）与 `rasterExportService`/`cesiumRasterExport` 2D/3D 无损 `.tif` 导出，统一弹窗收敛至 `overlayDialog.ts` + `GlobalLoading`；精简 `ShareData` 移除 `HENU_暗黑风格.tif` 并修正 `building7.png` 为真 PNG；四路审查修复 Gemini `model` 路径注入、`platform` 模式越权覆盖与 `custom→platform` 继承、`allow_loopback` 下载端 SSRF 放大、平台额度并发 TOCTOU（原子预扣+全路径退费）、`resume_pipeline` 孤儿占坑与并发槽位 TOCTOU、轮询整文件读阻塞（新增 `has_staged_raster`）、解码前尺寸校验与 `32MB` 强制、`clone_checkpoint_for_resume` 清理后续阶段、`agent_chat` 超时钳制残留、取消在途 `/start`/`/resume` 与 Agent 中止主动取消后端任务、`useChatOrchestrator` 响应式代理更新、3D `getViewportExtent()` 守卫、Mode 1 矢量化配置残留、`PresenceVerificationModal` 顶替误取消、`GlobalLoading` 焦点陷阱/滚动锁/无障碍/`aria-live` 及全部 UI 约定门禁回退（原生 `<select>` 0、内联 `<svg>` 12、hex 168<169）、`extrudedBuildingBatch` 高度渐变覆盖分类设色、`tilesetMaterial` float32 抖动与零法线 `NaN` 守卫、`tilesetTerrainConform` 剔除标志恢复等，补齐回归测试并全绿通过 `871` 后端 / `1525` 前端用例及 8 项仓内门禁。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
| **V3.7.64** | 2026-12-30 | Cesium 四层渲染金字塔、合批建筑群逐栋真地形贴地与交互/分类设色、3D Tiles 逐顶点贴地 3.0 精修、后端 3D Tiles 1.1 四叉树切片引擎、高基数唯一值、URL `ut` 生命周期修复与四路审查收口：新增 `vectorRenderPipeline.ts` / `VectorPrimitiveBatch` / `ExtrudedBuildingBatch`（单 `Primitive` + GPU 拉伸、`CullFace.BACK`、微 AO 与 `fwidth` 韵律线、3D 射线单栋拾取高亮、自动用途/高度分类设色与 `buildingBatchTerrain.ts` 平原/丘陵逐栋真地形贴地 + 裙边）及通视射线 `PolylineCollection`；后端新增 `baimo_tiles_engine.py`（`POST /api/georef/baimo-tiles`）与离线 `Scripts/geojson_to_3dtiles.py`；3D Tiles 贴地 3.0 升级紧包络各向异性 ENU 网格、基线/残差拆分、视野局域高密子网格与受限外联 BFS 展开；同步更新全套 Cesium 贴地架构与方案文档；四路审查修复后端事件循环阻塞与信号量外解析、`MAX_TOTAL_VERTICES` 防护、`RecursionError` 400、地球曲率 `base_u`、跨日期变更线展开、`ZIP_STORED` 流式写 `.glb`、sRGB→linear 色彩与 CLI 安全守卫，以及前端 `resolveSubTilesetUrl` 同源防环与超时、`fillHoles` 边缘无偏填洞与有效样本中位数、`MAX_CONFORM_SPAN` 真实生效、贴合采样分片、外部 Tileset shader 销毁、批句柄升格重绑、`vectorPrimitiveBatch` 30% 阈值/零有效保 Z/`terrainFitted` 状态与高亮一致性、`buildingBatchPicking` 斜视补角、拆分 `vectorBatchHelpers.ts`/`cesiumEntitySnapshot.ts`（`CheckArchGuardrails` 全绿）、`guestIdentity` 登录态保护、`//`/`/\` 开放重定向与 `#hash` 保留、高基数唯一值性能保护、`Escape` 捕获拦截与 `cesiumLabelLayout` 空椭球体守卫。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
| **V3.7.63** | 2026-12-29 | 全站游客功能解禁 + 全栈 5 阶段性能/加载/渲染/后端深度优化 + 暂存区四路审查集中修复：开放游客保存 AI 配置/模型偏好/用户偏好/头像/昵称及 `X-Guest-Token` 退出（`require_account` 精确收敛至 6 个纯凭据端点）；Phase 1–5 全部 28 子项收口（消除 `/home` 3s 硬等与 15s 错误挂起、Token SWR 缓存、去重 `auth/me`/`ip-locate`/并发 GPS、折叠态免挂载 `SidePanel`、`useAppVersionCheck`/`TurnstileWidget` 脱离 `axios`；开启 Cesium 按需渲染与租约、`hudVisible` 拾取门控、隐藏态停表、并发 `bootCesium` 与单次落位切换、`shallowRef` 图层库与 1.146 切图器；`index-*.css` −51.6%、`HomeView`/`CesiumContainer`/`RegisterView` 大幅瘦身且 5/5 包预算 `TIGHTEN`；OL/Cesium 惰性序列化与属性表、`O(1)` 懒建底图、rAF 节流/分帧编译与去 `deep` watch；Nginx `gzip_proxied any` + `upstream keepalive` + SSE 分流、热路径 `ETag`/`304`/CORS `max_age=86400`、0 人在线零空转 fsync 与 `token_sig` 索引、非阻塞 IP-Geo/Gravatar/Supabase、重库懒导入 + `sqlite3` `download_task` + 轻量 `asyncio` 调度使冷启动 `import app` 1,096.9→608.8 ms、纯 ASGI 中间件与 30s 瓦片 host 预检缓存）；四路审查修复跨游客 `lastrowid` 劫持、`/models` singleflight 取消挂起、`online_mirror` 游客昵称与心跳刷新、闭连接自愈、调度器生命周期与同日双触发、`_dt_to_sql` 定宽与 `BEGIN IMMEDIATE`、`chunked` 413 与上标数字校验、2D→3D 直传 GeoJSON、原地 `splice` 底图缓存失效、`features: null` 计算几何与字段能力、`layerList` 响应式、瓦片网格点击优先级、默认底图竞态、登录前偏好标记误消费、斜视 URL 保留、`waitForAgentMapViewReady`、CZML 租约同步、指南针小角度同步、地面大气渐隐、`symbolsEqual` 与分帧 `sourceStyles` 提交等。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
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

<sub>V3.7.65 · 开发中 · 最后更新 2026-12-31</sub>

</div>
