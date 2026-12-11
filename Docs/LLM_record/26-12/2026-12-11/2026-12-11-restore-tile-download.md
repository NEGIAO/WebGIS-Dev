# 恢复瓦片下载后端与双模式增强

- **日期与时间**：2026-12-11 10:05 ~ 10:40
- **任务等级**：L3（跨模块恢复整个后端域 + 新增双模式与重采样 + 前端改造 + 门禁 + 结构树/版本/日志全流程）
- **方案文档**：[`Docs/TODO/2026-12-11-download-backend-restore-enhance-plan.md`](../../../TODO/2026-12-11-download-backend-restore-enhance-plan.md)（已获用户批准，四项决策见方案头部）
- **版本**：V3.7.28 → V3.7.29

---

## 问题分析

**核心症状**：用户需恢复被移除的瓦片下载功能，并增强为「指定分辨率 / 指定瓦片层级」双模式、可选重采样、可选裁剪。当前 main（V3.7.28）无 `/api/download/*` 端点，前端面板调用会 404。

**根本原因**：`1b7319174`（V3.6.5，2026-09-15）为 HF 合规把整个 `backend/domains/**` 删除（含下载域 28 文件 + `external_proxy.py`），瓦片域迁至独立仓 `tile-proxy` + VPS。V3.6.18 曾在 `tiles-full-v3.6.18` 分支整域恢复，但该分支未并入 main，后续 V3.7.x 主线继续演进，下载域始终缺席。

**受影响模块**：
- 后端：`domains/tiles/**`（新增）、`app.py`（接线）、`check_app_import.py`（门禁）、配额链路（保留，复用）
- 前端：`useDownloadStore.ts`、`api/download.ts`、`MapDownloader.vue/.ts`、`locales/{zh-CN,en-US}/misc.ts`
- 文档：backend-structure.md、README（三处）、CHANGELOG

**方案选型**：
- 恢复范围：只恢复 `download/` 子域 + 必要 `infra/`，**不恢复**代理/纠偏（平台红线），经用户确认。
- 重采样：由初始的"强制重采样"改为**可选开关**，经用户调整确认——提供则降采样到目标，不提供则保留优于目标的原始瓦片精度。
- 门禁：方案 A（从禁令移除 `/api/download`，保留 `/proxy/*`、`/tiles/*`），经用户确认。
- 分辨率口径：中心纬度地面分辨率，经用户确认。

---

## 修改内容

1. **恢复后端下载域最小集（10 文件）**：从 `tiles-full-v3.6.18` 分支读取历史内容写入工作区（全程 `git show` 只读 + 重定向，未做任何 Git 写操作）。
   - `backend/domains/__init__.py`
   - `backend/domains/tiles/__init__.py`（PEP 562 懒加载，仅代理符号惰性加载）
   - `backend/domains/tiles/infra/{__init__,http_headers,net_guard}.py`
   - `backend/domains/tiles/download/{__init__,download,download_task,tile_engine,task_scheduler}.py`

2. **双模式与可选重采样（后端）**：
   - `tile_engine.py`：`build_geotiff_from_tiles` 新增 `zoom` / `resample_to_target` 入参；新增 `resample_geotiff_to_resolution()`（保持地理范围的 bilinear 重采样，目标更精细时跳过）。
   - `download.py`：`CreateDownloadTaskRequest` 加 `zoom`（0–22）、`resample_to_target`（默认 false），`resolution_m` 改可选；互斥校验（二选一）；`_estimate_tile_count` 与 `/estimate-tiles` 支持 zoom；文件名层级模式用 `z{N}`；进度消息体现重采样。

3. **后端接线**：`app.py` 加 3 行 import + lifespan startup 初始化任务库/调度器 + shutdown 关闭 + `include_router(download_router)`。

4. **门禁**：`check_app_import.py` 从 `FORBIDDEN_PATH_PREFIXES` 移除 `/api/download`，同步头注释与 print 文案。

5. **前端面板改造**：store 加 `tileMode`/`zoomLevel`/`resampleToTarget` 三字段，`buildTaskPayload` 按模式二选一发参，`updateEstimatedTileCount` 按模式传参；`api/download.ts` 估算支持 zoom；`MapDownloader.ts` watch 加依赖；`MapDownloader.vue` 加分段切换 + 层级输入 + 重采样勾选（含 `pointer: coarse` 触屏档）；双语 i18n 补 7 条文案。

6. **文档**：backend-structure.md 新增 domains 树并改写过时说明；README 三处版本；CHANGELOG 条目；方案文档状态更新。

---

## 修改原因

恢复历史长期稳定运行的瓦片下载能力，满足「指定分辨率 / 指定瓦片层级」双模式、可选重采样、可选裁剪的实际数据获取需求；目标为**本地功能验证**，不涉及 HF 后端限制。

---

## 影响范围

- 瓦片下载（新增 `/api/download/*` 六个端点）、配额链路（复用现有）、任务库（本地 SQLite 新表 downloadtask）、前端下载面板。
- 不触碰 `PROXY_ALLOW_PRIVATE_HOSTS` 等红线 9 生产基线；不挂任何代理路由。

---

## 解决方案

从历史分支恢复最小可用集 → 在瓦片引擎层实现双模式分流与可选重采样 → 路由层做互斥校验与配额结算 → app 接线 → 门禁放行 → 前端面板增量改造 → 双语 i18n。重采样与裁剪都只影响写出环节，不改变请求的瓦片数量与配额消耗。

---

## 性能指标

本次为功能恢复与增强，未做性能基准测试。估算模型沿用历史：`_estimate_duration = tile_count / MAX_CONCURRENCY × 0.1 × 1.5 + 30`（秒），MAX_CONCURRENCY=10。

---

## 测试方案

**Agent 已执行**（venv：backend/.venv，Python 3.13）：
- 后端 `py_compile` 全部改动文件：通过。
- 分辨率→层级数值验证：5m→z15 实际 3.668m（优于）、10m→z14 7.335m、30m→z12 29.341m。
- 重采样单元验证：10m→20m 降采样 256×256→128×128，地理范围不变；5m（更精细）正确跳过。
- 请求模型双模式参数：分辨率模式/层级模式均正确解析。
- `_estimate_tile_count` 双模式：res=5m 130 片、z14 35 片、z15 130 片、都不给 0。
- `check_app_import.py` 门禁：`[OK] import app 通过（桩三方：无）`、`[OK] 路由断言通过（共 132 条）`，日志含「已注册瓦片下载路由」。
- 路由表确认：`/api/download/{tasks, tasks/{id}, tasks/{id}/cancel, tasks/{id}/file, estimate-tiles}` 共 5 端点齐全。
- 互斥校验端到端（TestClient + override require_login）：两者都给→400、都不给→400、单独给→通过。
- 创建任务落库（禁用后台执行）：分辨率模式 200（130 片）、层级模式 200（35 片），均 pending 入库。
- **本地假瓦片服务端到端**：z14 模式 1 片原生 9.55m/px；5m 重采样关 z15 4 片 4.78m/px（resampled=False）；5m 重采样开 z15 4 片 6.52m/px（resampled=True，对应地面 5m）。
- 前端 `vue-tsc --noEmit`：0 错误；`eslint`（6 个改动文件）：0 问题。
- 结构树门禁：795/795（该脚本只检查前端；后端结构树已手动同步）。

**待用户实机验证**：
- 本地起后端 `uvicorn app:app --port 7860` + 前端 dev，确认 `/api/download/*` 可用（注意：HF 部署基线不挂该路由）。
- 用真实瓦片模板分别提交：① 分辨率模式 5m + 重采样关（预期 GeoTIFF 分辨率 ≤5m、保留高精度）② 分辨率模式 5m + 重采样开（预期地面分辨率≈5m）③ 层级模式 z14（预期原生分辨率、瓦片数与估算一致）④ 裁剪开/关对比输出尺寸与传输量。
- 配额预扣/多退少补核验（提交→完成→余额变化）。

---

## 变更文件清单

**新增（10）**：`backend/domains/__init__.py`、`backend/domains/tiles/__init__.py`、`backend/domains/tiles/infra/{__init__,http_headers,net_guard}.py`、`backend/domains/tiles/download/{__init__,download,download_task,tile_engine,task_scheduler}.py`

**修改**：`backend/app.py`、`backend/scripts/check_app_import.py`、`frontend/src/domains/common/data-import/stores/useDownloadStore.ts`、`frontend/src/api/download.ts`、`frontend/src/domains/ol/components/MapDownloader.ts`、`frontend/src/domains/ol/components/MapDownloader.vue`、`frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`、`Docs/Guide/backend-structure.md`、`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/TODO/2026-12-11-download-backend-restore-enhance-plan.md`、本篇日志。

### 收尾修正：下载基址去掉独立节点（同日追加）

用户实机反馈：`npm run dev` 时下载请求端口错、线上也未走 HF URL。根因是恢复主后端后遗留了旧的双轨配置——`deploy/.env`/`.env.local` 仍配 `VITE_DOWNLOAD_SERVICE_URL=https://gis.negiao.cn:8443`，`USE_REMOTE_SERVICE=true` 把请求导向已停用的独立节点。

- **修复**：两个 env 文件清空该值 → `DOWNLOAD_SERVICE_BASE_URL` 跟随 `VITE_BACKEND_URL`。env 派生实测：dev=`/`（同源，vite proxy→7860）、prod=`https://negiao-webgis.hf.space`（HF URL）；`USE_REMOTE_SERVICE=false` 复用 `backendAPI` 带登录态。
- **验证**：`api/backend/client.ts` 响应拦截器对 blob/arraybuffer 保留完整 response，切回 `backendAPI` 后文件流下载兼容无需改调用层。
- **同步**：`publicRuntime.ts`/`api/download.ts`/`MapDownloader.ts` 注释、`.env.example`、`catalog.py`、README（中英）、backend README、`download-service.md` 架构文档、CHANGELOG 第 9 条。
- **修改追加**：`deploy/.env`、`deploy/.env.local`、`deploy/.env.example`、`backend/config/catalog.py`、`frontend/src/config/publicRuntime.ts`、`backend/README.md`、`Docs/README_EN.md`、`Docs/Architecture/download-service.md`（README.md/CHANGELOG/本篇已在清单内）。

---

## 遗留与风险

- **实机未验证**：所有端到端验证用的是本地假瓦片服务，真实第三方瓦片源（天地图/高德等）的兼容性需用户实机确认。
- **配额预扣场景**：venv 测试用 fake user 直接调 quota 函数，真实登录态下的 402/429 分流未在本机完整跑通。
- **HF 部署**：`change_app_import` 门禁已放行 `/api/download`，HF 部署侧须自律不挂 `download_router`（方案 A 的代价，用户已确认）。
- **重采样插值**：用 bilinear，对影像类瓦片合适；如需无插值可切 `Resampling.nearest`。
- **未新增限流**：大范围高分辨率下载瓦片数可能很大，沿用历史上限，本次未加新限流。

---

## 交接块

- **本次版本**：V3.7.29（2026-12-11）
- **任务等级**：L3
- **一句话结论**：从历史分支恢复瓦片下载后端最小集，实现分辨率/层级双模式、可选重采样与裁剪，前端面板同步改造，全套门禁与本地端到端验证通过。
- **改动文件**：见「变更文件清单」
- **日志路径**：Docs/LLM_record/26-12/2026-12-11/2026-12-11-restore-tile-download.md
- **门禁结果**：check_app_import ✅（132 路由）/ py_compile ✅ / vue-tsc ✅ 0 错误 / eslint ✅ 0 问题 / CheckStructureTree ✅ 795/795
- **待用户操作**：本地起后端+前端实机跑四种下载场景；确认后自行执行 git add/commit（Agent 未做任何 Git 写操作）
- **遗留与风险**：真实瓦片源兼容性未实机验证；HF 部署须不挂 download_router；bilinear 插值可按需切换
- **下一步建议**：先用本地前端面板提交一单层级模式（z=14）小范围，确认 GeoTIFF 产物可打开、坐标正确，再测分辨率模式两档重采样开关

```
V3.7.29

summary:
恢复瓦片下载管线并新增分辨率/层级双模式与可选重采样（L3）

1、- 从 tiles-full-v3.6.18 分支恢复 domains/tiles/download 最小集（仅本地下载，非代理），app.py 挂 download_router 与 lifespan 调度器
2、- 新增指定分辨率/指定瓦片层级双模式（互斥校验），分辨率模式 ceil 选优于目标的层级；重采样改为可选开关，裁剪仍可选
3、- 前端下载面板加模式切换/层级输入/重采样勾选与双语 i18n；check_app_import 放行 /api/download；版本 V3.7.29 + CHANGELOG + 结构树 + 日志
```
