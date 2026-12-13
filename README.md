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

**NEGIAO's WebGIS** 是前后端分离的双引擎GIS平台（当前版本 V3.7.32）：同一份数据在 OpenLayers 2D 与 Cesium 3D 间切换联动。

<details>
<summary><strong>项目详解</strong> — <sub>定位 · 特色 · 技术栈 · 模块全景 · 文档说明</sub></summary>

**定位**：2D / 3D 双引擎同源视图平台——图层树、数据导入、账号体系与 AI 命令总线在两域共享。前端托管 GitHub Pages，后端以 Docker 部署于 Hugging Face Spaces，通过 REST API 通信。

**特色**

| | |
|:---|:---|
| **AI 影像地理重建** | 导出标准画幅瓦片 PNG 供外部 AI 超分重建、要素提取、变化检测或目标识别，一键回注 WGS84/EPSG:3857 坐标与 RGBA 透明通道为 GeoTIFF，直入 2D/3D 地图参与量测与分析 |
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
> AI Agent 协作开发前请先阅读 [`Docs/Force_command.md`](Docs/Force_command.md)（含红线与门禁）。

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
| **查功能实现** | [底图源](Docs/Architecture/basemap-source-system.md) · [数据导入](Docs/Architecture/multi-format-data-import.md) · [空间分析](Docs/Architecture/spatial-analysis-backend.md) · [Agent 能力](Docs/Architecture/agent-capability-system.md) · [账号与配额](Docs/Architecture/account-system-ai-quota.md) |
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

# 全栈单容器（nginx 静态 + FastAPI，单端口 7860）
docker compose -f deploy/docker-compose.yml up -d --build
# → http://localhost:7860 （API 文档 /docs）

# 生产双轨：push main 后 CI 自动部署前端静态轨；全栈轨组装镜像推送 HF Space
# 手动等价：docker build -t negiao/webgis -f deploy/Dockerfile .
```

后端镜像：`negiao/webgis_dev:V3.5` / `:latest`（构建于 2026-08，滞后于源码；需一致请本地 `--build`）。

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
| 单元测试 | 覆盖有限 | 后端 6 个 unittest 文件；前端 Vitest 20 项通过；门禁另含 ESLint + SFC 编译 + `vue-tsc --noEmit` |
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
| **V3.7.32** | 2026-12-13 | 范围来源统一 + 影像往返增强 + 双引擎联动 + 架构/UI 清理与审查修复（合并原 V3.7.32–V3.7.40 批）：① **ExtentPicker 四来源**——框选/当前视图/上传边界文件（GeoJSON/KML/KMZ/SHP）/从图层取范围，二三维对齐且任何来源都绘制选区；「从图层取范围」由选择器经 olMap 自枚举（managedLayerId 口径），修复 provide 转发静默失效与 `tocWired` 原型 getter 模板不可见；影像右键新增「边框加入图层树」（命令分派不再误判 CSV、SidePanel 事件转发补齐）；② **影像坐标往返**——8 个提示词方向预设（点击切换并复制）、PNG 截断回注治理（仅缺 IEND 无损补齐 + 有界 zlib 像素流校验拒绝半张图）、共享目录新增道路提取 GeoTIFF；③ **双引擎联动**——面板底图与地图瓦片双向绑定（getBasemap/setBasemap/外部广播契约），AI 三维 GeoJSON 无头导出保留 billboard 点与内洞/岛；④ **架构与 UI**——Cesium 官方类型替代全量 any、ControlsPanel 迁 common/shell、TOC 拆分上传/样式子组件并保留页签状态、Object.assign 混入清零、Font Awesome/BootCDN 下线改 Lucide/BrandIcon、坐标 HUD 双语；⑤ **文档**——统一符号化与标注系统调研评审稿（待批准）、TODO 归档对账与结构树同步 |
| **V3.7.31** | 2026-12-13 | 双面板 UI 重构 + 技术债清理 + 属性表 P2-4 + 首屏主包瘦身（合并原 V3.7.31–V3.7.33 批）：① **底图浮层与三维控制台 UI 重构**——`LayerControlPanel` 改深色半透磨砂玻璃 + 搜索与底图选择器通栏一体化白卡（根治底图名截断），底部工具条桌面/移动端同构（`HD` 徽标 + `Globe` 经纬线）；`CesiumToolPanel` 全页签改品牌渐变横幅 + 独立 `.ctp-tabs` 消除主题串扰、场景概览格支持一键跳组、`LilGuiControls` 去双层套框；② **属性表 P2-4 与首屏拆包**——`searchText` 惰性化 + 属性直算签名、列宽 `localStorage` 持久化（50 图层 LRU）、CSV「当前视图 / 全部行」双模式导出；`ol-mapbox-style` 与 4 个非首屏子面板改按需加载，`HomeView` 自 `1,278.02 kB` 降至 `908.74 kB`（gzip `353.31 → 265.27 kB`）；③ **技术债与门禁加固**——清零 Pydantic V2 / `httpx` / `pytest-asyncio` 告警，`CheckConfigRegistry.py` 补齐 `publicRuntime.ts` helper 与 `vite.config.ts` 扫描（`VITE_` 13→25）并补 2 项回归单测；④ **Code Review 收口**——修复同名列宽持久化串用、列宽拖拽中断残留、`overview-tile` 转 `<button>` 后字体未继承；自定义 XYZ/MVT 刷新后默认在 TOC 隐藏；UI 色值基线收紧至 `819` |
| **V3.7.30** | 2026-12-12 | 遗留收口与全栈加固（合并原 V3.7.30–V3.7.32 批）：① **安全与 CI 门禁**——取消 Dependabot 自动合并并接入 7 项仓库门禁；SMTP 强制 TLS/STARTTLS；接入默认关闭的 Turnstile 人机校验与发码独立 IP 限频；② **影像坐标往返与图层能力**——`GeorefStudio` 新增 1:1 等 6 档宽高比预设、提示词动态注入及高缩放层级空瓦片/占位图自动探测回退；OL 图层树新增栅格边框切换（`toggleUserLayerExtent`）与在线服务子层独立透明度/WMS 样式映射；③ **天地图属性与 OL 增强**——天地图全链路保留原始属性与合并对齐；行政区划跨级搜索与 `lng,lat` 点查；底图/卷帘/在线服务 z-index 带拆离；自定义 XYZ/MVT 刷新后自动恢复 TOC；④ **UI 原语与架构解耦**——新增 `UiEmpty`/`UiMenu`/`UiPopover`/`UiTabs` 并清零全仓原生 `<select>`，修复 `HomeView.vue` 硬编码色值；消除 `common→ol`/`ol→cesium` 跨域依赖并惰性化认证 HTTP 门面 |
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

<sub>V3.7.32 · 开发中 · 最后更新 2026-12-13</sub>

</div>
