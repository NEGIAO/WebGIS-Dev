<p align="center">
  <a href="../README.md">中文</a> | <a href="./README_EN.md">English</a>
</p>

<h1 align="center">NEGIAO's WebGIS</h1>

<p align="center">
  <strong>2D / 3D Dual-Engine Full-Stack WebGIS Platform</strong><br />
  On-the-fly rectification of non-standard tiles · Vector-tile building footprints · 3D physics simulation · Spatial analysis · AI-driven map control
</p>

<p align="center">
  <em>Vue 3.5 (TypeScript) · OpenLayers 10.11 · Cesium 1.146 · Rapier 0.21 · FastAPI</em>
</p>

<p align="center">
  <a href="https://vuejs.org/"><img src="https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs" alt="Vue" /></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/Vite-8.3-646CFF?logo=vite" alt="Vite" /></a>
  <a href="https://openlayers.org/"><img src="https://img.shields.io/badge/OpenLayers-10.11-FFD700?logo=openlayers" alt="OpenLayers" /></a>
  <a href="https://cesium.com/"><img src="https://img.shields.io/badge/Cesium-1.146-64B5F6?logo=cesium" alt="Cesium" /></a>
  <a href="https://fastapi.tiangolo.com/"><img src="https://img.shields.io/badge/FastAPI-0.100+-009688?logo=fastapi" alt="FastAPI" /></a>
  <a href="https://pages.github.com/"><img src="https://img.shields.io/badge/Frontend-GitHub%20Pages-black?logo=github" alt="Frontend" /></a>
  <a href="https://huggingface.co/"><img src="https://img.shields.io/badge/Backend-Hugging%20Face-FFD21E?logo=huggingface" alt="Backend" /></a>
</p>

<p align="center">
  🚀 <strong>Live demo</strong>: <a href="https://webgis.negiao.cn"><strong>webgis.negiao.cn</strong></a> &nbsp;|&nbsp;
  🤖 <strong>Ask an LLM</strong>: <a href="https://deepwiki.com/NEGIAO/WebGIS-Dev">DeepWiki</a> &nbsp;|&nbsp;
  📌 <a href="#-version-history">Version history</a>
</p>

---

## 🎯 Overview

**NEGIAO's WebGIS** is a full-stack, front-end/back-end separated WebGIS platform with dual 2D/3D engines (current version: see the [root README](../README.md#-项目简介)): the same data can be switched and synchronized between OpenLayers 2D and Cesium 3D.

<details>
<summary><strong>Project details</strong> — <sub>positioning · highlights · tech stack · module map · docs</sub></summary>

**Positioning**: a dual-engine shared-source view platform where the layer tree, data import, account system and AI command bus are shared across both engines. The frontend is hosted on GitHub Pages; the backend runs in Docker on Hugging Face Spaces, communicating via REST API.

**Highlights**

| | |
|:---|:---|
| **AI imagery geo-reconstruction** | Closed-loop pipeline from ordinary images to GIS: export standard-ratio PNG tiles for any AI model (super-resolution, extraction, change detection, 3D generation), restore GeoTIFF / 2D vector / 3D model coordinates, or vectorize rasters & AI masks into RFC 7946 GeoJSON straight into the 2D/3D map and TOC ([Open Panel](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG) · [Case Study Demo](Guide/georef-ai-cropland-demo.md)) |
| **Dual-engine unified-source switching** | Bidirectional view sync, shareable URL state ([Open 3D View](https://webgis.negiao.cn/#/home?view=cesium&lng=114.302000&lat=34.814600&z=4000.00&l=3)) |
| **Non-standard tile rectification** | GCJ-02 / BD-09 resampled per tile to WGS-84, zero changes in either engine ([Open Layer Manager](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.Uxg)) |
| **Three-source building footprints** | Tencent / Amap / Tianditu share one decoding pipeline, auto-registered into TOC ([Open Building Fetch](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.PQ)) |
| **AI conversational map control** | Three key modes + function calling + dual-engine command adapters ([Open AI Assistant](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.1)) |
| **Dual-provider full-API route planning & animated tour** | Unified driving, transit, walking and riding planner powered by full Amap (backend-proxied) and Tianditu APIs: 11 driving strategies (10–20 multi-route), up to 16 waypoints, 32 avoid polygons (≤81 km² pre-check), license-plate restrictions, vehicle/ferry options and live traffic; transit bitmask, night buses and departure schedule; v4 cycling, smart candidate disambiguation and zero straight-line fallback. Renders live 2D/3D unified portrayal overlays (`start`/`end`/waypoints/hatched avoid areas) and a smooth step-by-step animated tour with directional SVG vehicle icons ([Open Panel](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.CUu) · [Architecture](Architecture/route-planning.md)) |
| **Basemaps & analysis** | 285 basemap presets, 9 draw types, 8 spatial operators and 3D effects ([Spatial Analysis](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.iIDD) · [3D Modules](https://webgis.negiao.cn/#/home?view=cesium&lng=114.302000&lat=34.814600&z=4000.00&l=3&ui=1.tZKWbQ70)) |

**Tech stack**

| Layer | Selection |
|---|---|
| Frontend | Vue 3.5 + Vite 8.3 + Pinia 4.1 + Vue Router 5.4 (full TypeScript strict mode) |
| 2D / 3D | OpenLayers 10.11 / Cesium 1.146 + Three.js 0.186 |
| Backend | FastAPI (Python 3.12) + Shapely 2.x + SQLite cache + SSE |
| Deployment | Frontend GitHub Pages / Cloudflare / Vercel; backend Hugging Face Docker |
| Quality | ESLint · `vue-tsc --noEmit` · structure-tree & config gates · CodeQL |

**Module map** (by engine domain)

| Domain | Modules |
|:---|:---|
| Cesium-specific | Scene navigation · atmosphere/lighting · volumetric cloud · wind field · fluid flood · shallow water · player roaming · planar route · route flight · 3D analysis |
| OpenLayers-specific | Drawing & measurement · spatial analysis · routing · place search · basemap · administrative divisions · URL state · startup orchestration |
| Common | Layer tree · data import · AI chat · compass · weather · user accounts · command bus · shell UI |

8 sidebar tabs (lazy-loaded): news / toolbox / route planner (driving · transit · walking · riding) / fengshui compass / building scraping / weather / AI geo-reconstruction / AI assistant.

> This README is a portal and index only. Full docs live in [`Docs/Guide/`](Guide/) and [`Docs/Architecture/`](Architecture/) (the latter uses Mermaid for module relationships and data flows).
>
> Working with an AI agent? Check [`AGENTS.md`](../AGENTS.md) and [`Force_command.md`](Force_command.md) (red lines and acceptance gates).

</details>

---

## 🖼️ Feature preview

<div align="center">

| **🗺️ Basemap swipe** | **🧭 Fengshui compass** |
| :---: | :---: |
| <a href="https://github.com/user-attachments/assets/c8cb6f16-04e0-4b9a-983f-22538e0bd65a"><img src="https://github.com/user-attachments/assets/c8cb6f16-04e0-4b9a-983f-22538e0bd65a" width="400" /></a> | <a href="https://github.com/user-attachments/assets/acbb5a56-bff7-44c3-848b-dbe178c52301"><img src="https://github.com/user-attachments/assets/acbb5a56-bff7-44c3-848b-dbe178c52301" width="400" /></a> |
| **📐 2D data management** | **☁️ 3D roaming & cloudscape** |
| <a href="https://github.com/user-attachments/assets/da18b733-8979-4beb-9ac6-c07423b86ba2"><img src="https://github.com/user-attachments/assets/da18b733-8979-4beb-9ac6-c07423b86ba2" width="400" /></a> | <a href="https://github.com/user-attachments/assets/7bedba67-d965-4640-ac32-f5d75630e434"><img src="https://github.com/user-attachments/assets/7bedba67-d965-4640-ac32-f5d75630e434" width="400" /></a> |
| **🤖 AI assistant** | **🌊 Dynamic flood analysis** |
| <a href="https://github.com/user-attachments/assets/b79777bb-6227-4375-898a-d3a612888294"><img src="https://github.com/user-attachments/assets/b79777bb-6227-4375-898a-d3a612888294" width="400" /></a> | <a href="https://github.com/user-attachments/assets/e26761db-8f91-4f05-90f2-106b28223ab5"><img src="https://github.com/user-attachments/assets/e26761db-8f91-4f05-90f2-106b28223ab5" width="400" /></a> |

<p align="center"><strong>🏢 Building footprint scraping · Tencent / Amap / Tianditu vector tiles</strong></p>
<p align="center"><a href="https://github.com/user-attachments/assets/b823dd99-1f51-46a2-821c-7778e2b008e6"><img width="1280" height="718" alt="Building footprint scraping demo" src="https://github.com/user-attachments/assets/b823dd99-1f51-46a2-821c-7778e2b008e6" /></a></p>

</div>

---

## 🧭 Navigate by intent

| I want to… | Go here |
|:---|:---|
| **Try it** | [Live demo](https://webgis.negiao.cn) · [DeepWiki](https://deepwiki.com/NEGIAO/WebGIS-Dev) |
| **Run locally** | [Quick start](#-quick-start) · [Configuration](Guide/configuration.md) · [OAuth deployment](Guide/oauth-deployment.md) · [FAQ](Guide/faq.md) |
| **Understand architecture** | [System overview](Architecture/system-architecture.md) · [Dual engine](Architecture/ol-cesium-dual-engine.md) · [CI/CD](Architecture/cicd-pipeline.md) · [Deployment & domains](Architecture/deployment-relationship.md) · [Three-tier config](Architecture/configuration-three-tier.md) · [All docs](Architecture/) |
| **Contribute** | [Force_command](Force_command.md) · [Handover](Guide/handover.md) · [Conventions](Guide/dev-conventions.md) · [Dev guide](Guide/dev-guide.md) · [Records](LLM_record/) |
| **Find a feature** | [Basemaps](Architecture/basemap-source-system.md) · [Data import](Architecture/multi-format-data-import.md) · [Route planning](Architecture/route-planning.md) · [Spatial analysis](Architecture/spatial-analysis-backend.md) · [Agent capabilities](Architecture/agent-capability-system.md) · [Accounts & quota](Architecture/account-system-ai-quota.md) |
| **Find code** | [Directory overview](Guide/project-structure.md) · [Frontend tree](Guide/frontend-structure.md) · [Backend tree](Guide/backend-structure.md) |
| **Trace history** | [Version history](#-version-history) · [CHANGELOG](Guide/CHANGELOG.md) · [Plans & TODO](TODO/README.md) · [Past decisions](Architecture/decisions/) |
| **Demos & samples** | [Open AI Reconstruction Panel](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG) · [AI Geo-Reconstruction Demo](Guide/georef-ai-cropland-demo.md) · [Video Tutorial](https://meeting.tencent.com/crm/NQ8R4yyp1a) · [Docs/Demo](Demo/README.md) |

---

## 🚀 Quick start

**Prerequisites**: Node.js 24.x (`frontend/.nvmrc` / `engines.node ">=24 <25"`) · npm 11+ (`packageManager` records `npm@11.18.0`) · Docker Desktop (full-stack debugging only). Backend runs fixed at Python 3.12 in a container; bare `uvicorn` is not supported.

**One-click launch (Windows)**: double-click `LocalDev.bat` → frontend http://localhost:5173 · API docs http://localhost:7860/docs. Default admin `admin` / `123456` (development only; production requires `SUPER_USER`).

<details>
<summary><strong>Manual launch / dual-track deployment / local image</strong> — <sub>frontend · Docker single container · production dual-track</sub></summary>

```bash
# Frontend dev server
cd frontend && npm ci && npm run dev        # → http://localhost:5173

# Local dual-port dev (api :7860 + web :5173, real HMR)
docker compose -f deploy/docker-compose.yml up -d --build
# → frontend http://localhost:5173 · API docs http://localhost:7860/docs

# Production simulation (single container nginx + FastAPI, same as HF)
docker compose -f deploy/docker-compose.yml --profile prod up -d --build
# → http://localhost:8080 (API docs /docs)

# Production dual-track: push main → CI deploys static frontend; full-stack image pushed to HF Space
# Manual equivalent: docker build -t negiao/webgis -f deploy/Dockerfile .
```

Image: `negiao/webgis:latest` (referenced by compose; run `--build` locally for parity with source).

</details>

<details>
<summary><strong>Configuration: dual env files + three-tier secrets</strong> — <sub>L1 env vars · L2 admin panel · L3 Secrets</sub></summary>

| File | git | Purpose | `APP_ENV` |
|---|:---:|---|---|
| `deploy/.env` | tracked | Production baseline | `production` |
| `deploy/.env.local` | tracked | Local override | `development` |
| `deploy/.env.example` | tracked | Full key registry (no real values) | — |

| Tier | Where | Contents |
|:---:|---|---|
| L1 | `deploy/.env` / `.env.local` | URLs, ports, frontend `VITE_*`, public endpoints |
| L2 | Admin panel + database | Map tokens, Agent/LLM keys, basemaps, announcements |
| L3 | Hugging Face Secrets | `SUPER_USER`, OAuth secrets, SMTP password, Supabase key |

See [Configuration guide](Guide/configuration.md) and [Three-tier config architecture](Architecture/configuration-three-tier.md).

</details>

<details>
<summary><strong>Known limitations & current status</strong> — <sub>areas that may diverge from documentation claims</sub></summary>

| Item | Status | Notes |
|---|---|---|
| Online basemap export (GeoTIFF) | Main backend available (local) | Since V3.7.28 `/api/download/*` is back on the main backend; frontend base follows `VITE_BACKEND_URL` (same-origin locally / HF URL online). It is a local synthesis pipeline (not a relay) and the router is mounted unconditionally by `app.py`, see [download-service.md](Architecture/download-service.md) |
| Tile rectification (BD-09 / GCJ-02) | Moved out of repo, capability online | Moved to `tile-proxy`; HF Space policy forbids `/proxy/*`, see [tile-rectify-system.md](Architecture/tile-rectify-system.md) |
| News feed `cls` (CLS) | Upstream always 504 | Tab is empty; other 21 platforms work |
| News / tile direct connection | Intermittently unreachable in CN | Main channel is `vpn.negiao.cn` proxy |
| `frontend/package.json` version | Not maintained | Field is `2.0.0`; real version is README / CHANGELOG |
| Unit tests | Limited coverage | 33 backend unittest files (`uv run pytest`, 404 passing); 97 frontend Vitest files / 744 tests passing; gates also include ESLint + `vue-tsc --noEmit` |
| `engines` field | Not declared | Node version documented only (20 LTS) |

</details>

---

## ⚠️ Building data scraping compliance

<details>
<summary><strong>Data sources & usage boundaries (must read)</strong> — <sub>Tencent / Amap / Tianditu vector tile services</sub></summary>

| UI label | Real source | Implementation |
|---|---|---|
| Tencent | Tencent Maps (Tencent Location Service) | Building level (CE) only |
| Amap | Amap Open Platform | Building level (CE) only |
| Tianditu | National Geo-information Public Service Platform | Full parsing, 12 layer types |

- Use only in scenarios with official authorization or lawful research / teaching / personal learning;
- No bypassing access control, bulk collection, offline database building, redistribution or unauthorized commercial use;
- Users must comply with each source's terms and applicable laws, and bear final responsibility.

</details>

---

## 📜 Version history

> Full history in [CHANGELOG.md](Guide/CHANGELOG.md); only the latest 3 are shown.

Current release: [root README](../README.md#-版本演进). Full history: [CHANGELOG](Guide/CHANGELOG.md).

---

## 📊 Project data

<!-- 51.la real-time visits (excludes mirrors and API calls), parsed by CF Worker /api/51la, edge cache 300s. -->

<table align="center">
  <tr>
    <td align="center"><sub>Active recently</sub></td>
    <td align="center"><sub>Today visitors</sub></td>
    <td align="center"><sub>Today PV</sub></td>
    <td align="center"><sub>Yesterday visitors</sub></td>
    <td align="center"><sub>Yesterday PV</sub></td>
    <td align="center"><sub>This month PV</sub></td>
    <td align="center"><sub>Total PV</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.activeRecent&label=&color=4caf50&style=flat-square" alt="Active recently" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.todayUsers&label=&color=4caf50&style=flat-square" alt="Today visitors" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.todayPv&label=&color=4caf50&style=flat-square" alt="Today PV" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.yesterdayUsers&label=&color=4caf50&style=flat-square" alt="Yesterday visitors" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.yesterdayPv&label=&color=4caf50&style=flat-square" alt="Yesterday PV" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.monthPv&label=&color=4caf50&style=flat-square" alt="This month PV" /></td>
    <td align="center"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.metrics.totalPv&label=&color=4caf50&style=flat-square" alt="Total PV" /></td>
  </tr>
</table>

<p align="center">
  <sub><b>Updated</b></sub>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.negiao.cn%2Fapi%2F51la&query=$.updatedAt&label=&color=9e9e9e&style=flat-square" alt="Data updated at" />
</p>

<p align="center">
  📊 <a href="https://v6.51.la/s/mgk5Bj40SftrO77">Full 51.la report (anomalies / performance / referrers / live visits)</a>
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

## 📄 License & author

<div align="center">

[MIT License](../LICENSE) — free to use, modify and distribute. Public deployments should notify the author via [GitHub Issue](https://github.com/NEGIAO/WebGIS-Dev/issues) or yaonaigao@gmail.com.

**NEGIAO** — [GitHub](https://github.com/NEGIAO) · [Homepage](https://www.negiao.cn) · [DeepWiki](https://deepwiki.com/NEGIAO/WebGIS-Dev)

| Source | Frontend | Backend |
|:---:|:---:|:---:|
| [GitHub](https://github.com/NEGIAO/WebGIS-Dev) | [webgis.negiao.cn](https://webgis.negiao.cn) (GitHub Pages) | [Hugging Face](https://NEGIAO-WebGIS.hf.space) |

<sub>In development · release and update date: <a href="../README.md">root README</a></sub>

</div>
