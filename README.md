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

**NEGIAO's WebGIS** 是前后端分离的双引擎GIS平台（当前版本 V3.7.59）：同一份数据在 OpenLayers 2D 与 Cesium 3D 间切换联动。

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
| **V3.7.59** | 2026-12-27 | 2D/3D 路线与范围框选全面升级、Cesium 渲染/TOC 闭环修复、落地页首屏 15s 预览/按需分包/GPU 与移动端适配优化及审查收口：新增驾车/骑行/步行流线胶囊双人字方向箭头 SVG 并统一双端采样密度与朝向，调优起终点符号尺寸，修复 Cesium 逐步演示 `fromDegrees` 崩溃与路线图层 TOC 注册/显隐/透明度/定位/清除全链路；升级 2D/3D 高对比测绘取景框，支持 `ExtentPicker` 自动桥接 Cesium 3D、EPSG:3857 画幅比例锁定、大范围 `ArcType.RHUMB` 对齐、叠加层点击穿透与完成后自动隐藏；修复 Cesium 贴地标注深度裁切、`CesiumAdvancedEffects` setup 保留前缀警告（强化 `CheckVueParadigm.py`）、逆地理标注 TOC 默认开启、`BuildingFetchPanel` 合规框迁移至 `UiDialog` 及含按钮吐司点击正文收起；落地页首屏升级为 6 枚亮点卡片、双曲真实曲调编排（默认 15s 单次视觉预览后静息，完整演奏与进度条严格按需分包）与三环指南针流星 `<canvas>`，并完成全量代码审查修复（修复 `extentTocSources` 失败、`MapDownloader` 折叠保活泄漏、`CesiumExtentPicker` 销毁/相机锁死、硬件时钟负值回绕、乐谱力度覆盖、iOS `interrupted` 音频恢复、旋转 `<canvas>` 与 `-webkit-mask` 触屏/平板合成风险、`HeroPlayProgress` 窄屏拖拽布局与 `@lostpointercapture`、`cesiumPresentationBridge` 销毁守卫及模板展板背面剔除等）。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
| **V3.7.58** | 2026-12-26 | 双源全功能路径规划、统一符号实时叠加层、零直线兜底与 2D/3D SVG 交通工具平滑逐步演示动画：高德代理改为在 `app.py` 并列挂载（修复 `/api/proxy` 双前缀 404，前端支持新旧前缀自动回退）并补齐 v4 骑行信封归一化；全面开放高德驾车 11 种多方案偏好（10~20）、车型/轮渡、途经点（≤16）、避让区（≤32，含 ≤81 km² 预检）、车牌限行、道路聚合与公交位掩码/夜班车/出发时刻，天地图同步支持驾车 `mid` 途经点、空 XML 守卫与公交 `linetype` 位掩码（1/2/4/8/15）；新增 `planCardLabels.ts` 对重复候选方案标签智能消歧，移除全部直线兜底并改由全局 `useMessage()` 提醒；起终点、途经点、红斜线避让区与绘制草稿在 OL/Cesium 双端统一接入 `StyleDocument` 渲染并在逆地理完成后自动刷新地址；新增 `useRouteStepTour.ts` 与 4 枚独立矢量 SVG 交通工具图标，OL 走 RAF、Cesium 改用 `CallbackPositionProperty` / `CallbackProperty` + `acquireContinuous` + `postRender` 实现缓入缓出沿线平滑移动与航向旋转；同步修复 `createStyleDocument` 缺少 `schemaVersion: 1`、`enablePick` 互斥取消与 `RouteWaypointEditor` 卸载竞态，更新 README、README_EN、LandingView 与 `route-planning.md`。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
| **V3.7.57** | 2026-12-26 | 导出上游错误结构化分类、矢量化无缝全图分区、z19 前期拦截、全局遮罩统一取消与 OL 选中要素置顶：新增 `upstream_errors.py`（天地图受限/封禁/超时/无影像结构化 `code` 与 504/429/422/502 映射，探测遇 401/403/418/429 或整层网络失败立即短路不再盲目回退 5 层，前端 `silent` 单条精准提示消除双弹）；新增 `vectorize_seamless.py` 无缝全图分区（像素空间碎斑吞并 + 共享拓扑弧单次简化回退，零缝隙零重叠，`landCoverClassify` 预设自动开启并提供开关）；导出前按底图最大有效层级拦截 z19+ 并提供「切换为 Google 影像」一键恢复；`GlobalLoading` 母组件统一取消操作栏（`withImportMask` 内置 `AbortController`、`Escape` 取消、6 个 georef 请求与路线规划全部接通且取消后静默不弹错误）；`buildGeometryStyle` 对 hover/selected 整组 Style 置顶（9000/10000）消除相邻要素遮挡；落地页 13 张特色卡片新增站内直达面板链接、README / README_EN 同步直达链接、两个 HF 推送 job 补 `git lfs track "*.zip"`；并修复本次改动遗漏的两处后端探测测试契约与 zindex 日志文件漂移。([CHANGELOG](Docs/Guide/CHANGELOG.md)) |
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

<sub>V3.7.59 · 开发中 · 最后更新 2026-12-27</sub>

</div>
