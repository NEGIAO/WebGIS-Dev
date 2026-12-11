# 暂存区批次归并 V3.7.28 + 全量 Code Review（三轮）

- **日期与时间**：2026-12-11 12:44 ~ 14:35（三轮：首轮 12:44~13:05、二轮 13:00~13:20、三轮 14:15~14:35）
- **任务等级**：L2（暂存区审查、版本归并、文档同步、缺陷修复；无架构调整、无目录搬迁、无依赖增删）
- **版本**：V3.7.27（HEAD）→ **V3.7.28**（本批 10 个内部迭代号统一归并）

---

## 问题分析

**核心症状**：暂存区累积了 10 次同日/连日的增量改动，各自写了一条 CHANGELOG 与独立日志，内部迭代号一路推到 V3.7.37；`README.md` 三处版本号、版本演进表三行、`Docs/README_EN.md`、`backend-structure.md` 全部跟着漂。用户要求按 `Docs/Force_command.md` 做一次统一 Code Review、修掉潜在缺陷、把整批收敛为**唯一版本 V3.7.28**，并同步文档与文件树。

**根本原因**：
1. 功能是分 10 次增量完成的（在线统计加固 → 下载域恢复 → 坐标往返 → 画质档位 → 上传/文件名 → 422 → 层级提清 → 提示词 → blob 错误体 → 进度反馈），每次独立升修订号，但都属于同一次交付，不应各占一个版本号。
2. **版本基线被误判**：首轮把「工作区里自己刚改出来的 3.7.28」当成已发布基线，于是把本批定为 3.7.29。实际 `git show HEAD:README.md` 显示 HEAD 是 **V3.7.27**，因此下一个正式修订号就是 **V3.7.28**，本批应整批并入该号。

**受影响模块**：`backend/domains/tiles/**`（新增）、`backend/app.py`、`backend/api/{statistics,realtime_stats}.py`、`frontend/src/api/{download,georef,backend/client}.ts`、`frontend/src/domains/common/{data-import,shell,user}/**`、`frontend/src/domains/ol/components/MapDownloader.*`、`deploy/.env*`、`README.md`、`Docs/Guide/{CHANGELOG,backend-structure,frontend-structure}.md`、`Docs/Architecture/download-service.md`。

---

## 修改内容

### A. 版本归并（文档层）

| 文件 | 改动 |
|---|---|
| `Docs/Guide/CHANGELOG.md` | 把原「V3.7.29 下载/坐标往返（10 项）」与「V3.7.28 在线统计（9 项）」两条合并为单条 `### V3.7.28 (2026-12-11)`，按 `#### 一、在线人数统计加固` / `二、瓦片下载回归主后端` / `三、坐标往返` / `四、Code Review 补修（14 项）` / `五、门禁与验证` 分组；归并说明改为「内部迭代号 V3.7.28–V3.7.37 共 10 次，正式版本号以根 README 为准」 |
| `README.md` | 三处版本号 → V3.7.28；版本演进表合并重复的 3.7.28 两行、补回 V3.7.26，恢复恒定 3 行（3.7.28 / 3.7.27 / 3.7.26）；功能表「在线底图导出」行的「HF 基线不挂该路由」改为事实口径 |
| `Docs/README_EN.md` | 三处 → V3.7.28；版本表同样合并为 3 行；`HF Space baseline does not mount the route` 改为「由 `app.py` 无条件挂载」 |
| `Docs/Guide/backend-structure.md` | `V3.7.29` → `V3.7.28`（2 处）；「HF Space 部署基线（main）不挂 `download_router`」改为「由 `app.py` 无条件挂载，HF 上可达」 |
| `Docs/Architecture/download-service.md` | 版本 → V3.7.28；补 §2 双模式契约（`zoom` / `resample_to_target` / `bbox_crs`）、CORS `expose_headers` 契约；修正基址（不再是 `gis.negiao.cn:8443`）、前端接入表、运维第 6/7/8 条与缺陷表第 3 行等已失效段落 |
| `Docs/Guide/frontend-structure.md` | 清掉 `MapDownloader.vue` / `MyDownloadTasks.vue` 的「⚠️ `/api/download/*` 后端 V3.6.5 已删，HF 404」过期注释（该行此前被前序会话标记为「不顺手改」，本轮按用户「更新文件树」指令处理） |
| `deploy/.env`、`.env.example`、`.env.local`、`backend/config/catalog.py`、`backend/README.md`、`backend/domains/tiles/download/download.py`、`backend/tests/*`、`frontend/src/{api/download.ts,config/publicRuntime.ts,domains/ol/components/MapDownloader.ts,domains/common/data-import/components/GeorefStudio.ts}`、`Docs/TODO/2026-12-11-*.md` | 内部迭代号 `V3.7.29` / `V3.7.30` → `V3.7.28`（共 26 处） |

### B. 首轮 Code Review 补修（4 项，针对暂存区既有改动）

| # | 文件 | 缺陷 | 修复 |
|:--:|---|---|---|
| 1 | `frontend/src/api/backend/client.ts` | 用户主动取消（`AbortController`）在 `onRejected` 落进「请求已发出但没有响应」分支，被改写成通用 `Error` 并弹「网络异常」toast，`CanceledError.code` 丢失 → `MapDownloader` 的 `err.code === 'ERR_CANCELED'` 永不成立，「已取消」显示成「传输失败」 | `onRejected` 顶部放行 `axios.isCancel(error)` / `error.code === 'ERR_CANCELED'`，原样 reject |
| 2 | `download.py` / `api/download.ts` / `useDownloadStore.ts` | `create_download_task` 与 `/estimate-tiles` 直接用原始 bbox 估算瓦片数；`EPSG:3857` 米制坐标被 `_clamp` 截到 ±180，瓦片数恒为 1 → 预扣额度严重偏低、补扣必然失败（静默配额绕过）。实测同一 3km×2km 范围：误算 **1 片** vs 正确 **70 片** | 两处估算前统一 `_normalize_bbox` 转 4326；`/estimate-tiles` 增 `bbox_crs`；前端 `apiEstimateTileCount()` 增第 4 参 |
| 3 | `download.py` / `task_scheduler.py` | `_download_task_metadata` / `_cancelled_tasks` 无回收路径（原注释称「过期后由清理逻辑移除」但并未实现）→ 长跑进程内存无界增长 | 新增 `forget_task_metadata()`，`cleanup_expired_tasks()` 在 `commit()` 后同步 pop |
| 4 | `domains/tiles/__init__.py` | 包说明与 PEP 562 惰性导出仍描述已迁出的纠偏/直通代理子域（`_router` / `routes_rectify` / `proxy_shared` / `cache_cleanup`），访问即 `ModuleNotFoundError` | 按实际布局（`download/` + `georef/` + `infra/`）重写，删除死导出 |

### C. 二轮 Code Review 补修（8 项）

| # | 文件 | 缺陷 | 修复 |
|:--:|---|---|---|
| 5 | `georef/throttle.py`（新增）/ `georef/router.py` | `/api/georef/{export,restore}` 不扣配额且无频率限制：单次 `export` 最多抓 256 片、`restore` 解码 8192px 图片，登录账号可无限刷 | 进程内滑动窗口（按配额主体，12 次/60s），超限 429 + `Retry-After` + `code=GEOREF_RATE_LIMITED`；`estimate` 不限流 |
| 6 | `download.py` | `_estimate_tile_count` 漏转坐标系时静默返回 1（正是缺陷 2 的根因） | 经度绝对值 > 180 直接 `ValueError`，回归测试同步改为断言抛错 |
| 7 | `client.ts` | `parseBlobError()` 在 `onFulfilled` 已成死代码（axios 对 4xx 直接 reject） | 删除函数与错误分支，只保留 2xx 直通 |
| 8 | `MapDownloader.ts` | ① 层级模式文件名仍拼 `_5m`；② `Content-Disposition` 解码抛错会丢掉已下载完成的文件 | ① 按模式输出 `z{N}`；② 解码失败回落自生成名 |
| 9 | `GeorefStudio.ts` / `basemapTemplate.ts` | 运行时 token 为空时 `refreshLayerConfigs` 直接 return → OSM / 高德 / 星图等免 token 底图全部消失 | 首次必构建 + 空令牌检测（`&tk=` / `?key=`）排除缺 token 的源 |
| 10 | `GeorefStudio.*` | 降采样警示同时弹 toast 与内联常驻，同文案两次 | 移除 toast |
| 11 | `theme.css` / `MapDownloader.vue` | 剩余 5 处色值字面量无令牌 | 登记 `--state-success-bg` / `--state-success-gradient` / `--state-danger-bg`，色值归零 |
| 12 | `download_task.py` | `_utc_now()` 返回 UTC+8，命名误导（若被改成真 UTC，TTL 会整体偏 8 小时） | 改名 `_now_beijing()`，行为不变 |

### D. 三轮（本版最终归并复审新增，5 项）

| # | 文件 | 缺陷 | 修复 |
|:--:|---|---|---|
| 13 | `backend/domains/tiles/download/tile_engine.py` | **单波段（灰度）瓦片会终止整个下载任务**：`_decode_tile()` 用 `if colormap is not None` 判「有无调色板」，但 rasterio 在无调色板时**抛 `ValueError: NULL color table`**（本轮用 `.venv` 实测确认），不是返回 `None`。种子瓦片在 `try` 之外、批量瓦片只捕获 `CancelledError`，因此任何灰度瓦片源都会让任务直接 failed，报错还伪装成「瓦片抓取失败」 | 显式 `try/except ValueError` 兜住，按灰度保留（1 波段），由 `_write_tile_array` 复制成 3 波段写出；docstring 写明该异常语义 |
| 14 | `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | **「留空输出名」永远失效**：`outputBase` 直接调 `safeFileName()`，该函数对空串返回兜底 `georef`，于是恒为真——PNG 恒命名 `georef.png`、sidecar 恒 `georef.georef.json`、回注产物恒 `georef.tif`，后端生成的可读文件名与 `Content-Disposition` 全被丢弃，与「留空回落后端生成名」的设计相反 | 空输入返回空串，由 `exportPng` / `restoreTif` 回落后端名 |
| 15 | `backend/app.py` | **跨域读不到业务响应头**：CORS 中间件未声明 `expose_headers`，浏览器只放行 CORS 安全列表内的头，JS 读到 `null`（不报错、静默降级）。受影响：`Content-Disposition`（下载/回注文件名）、`X-Georef-Aspect-Warning` / `X-Georef-Downscaled-Warning`（回注构图与降采样告警，生产环境恒不触发）、`Retry-After`（429 等待秒数） | CORS 中间件补 `expose_headers=[Content-Disposition, X-Georef-Aspect-Warning, X-Georef-Downscaled-Warning, Retry-After]` |
| 16 | `backend/domains/tiles/georef/router.py` | 上传体积上限形同虚设：`await image.read()` 整读后才判 32MB（该端点不扣配额，超大请求先顶满内存）；sidecar 侧完全不限量 | 改 `read(上限+1)` 限量读，图片超限 413、sidecar 超限 400（`_MAX_SIDECAR_BYTES = 1MB`，与前端校验一致） |
| 17 | `backend/domains/tiles/download/download.py` | 预扣额度可能静默丢失：`pre_deducted` 定义在 `try` 内部，若「落任务行」阶段抛异常，任务不存在 → 后台终态退款永不执行 | `pre_deducted` / `current_username` / `user_role` / `quota_subject` 提到 `try` 外，兜底 500 分支先退还再抛错（退还失败只记日志，不掩盖原始错误） |
| 18 | 6 处文档 + `app.py` 注释 | **文档与代码矛盾（合规相关）**：`app.py` 无条件挂载 `download_router` / `georef_router`，但 `app.py` 头注释、`domains/tiles/__init__.py`、`backend/README.md`、`backend-structure.md`、`download-service.md`、`check_app_import.py` 六处均称「HF 部署基线不挂 `download_router`」，会误导后续会话以为 HF 上该路由不可达 | 统一改为事实口径：两组路由随 `app.py` 无条件挂载、HF 上可达；是否开放属部署方平台政策决策，当前无开关。顺带补登 `georef/throttle.py` 到包目录树、修正 `backend/README.md` 的「15 组路由 / 不含底图下载服务」与 `download-service.md` 的失效段落 |

---

## 修改原因

1. **版本 SSOT**：§5 要求「L2/L3 任务各自 +1 修订号」。同一次交付被拆成 10 个版本号会污染版本历史语义；且首轮把基线误判为 3.7.28，导致本批号虚高一级。归并后与 V3.7.17 / 20 / 24 / 25 / 26 的历史处置口径一致。
2. **缺陷 1/13**：都是「一处异常终止整条链路」的硬故障，用户侧表现为「下载失败但原因不明」。
3. **缺陷 2**：配额正确性问题，失效方向是「少扣」，属经济面漏洞；`_normalize_bbox` 早已存在，只是估算路径没走它。
4. **缺陷 3/17**：长跑服务的资源与账务正确性——内存无界增长、额度静默丢失。
5. **缺陷 14/15**：静默降级类缺陷（不报错、只是行为与设计不符），最难排查，必须在归并前修掉。
6. **缺陷 18**：合规边界被文档错误描述，风险高于普通文档漂移。

---

## 影响范围

- **配额链路**：`/api/download/tasks` 预扣与 `/estimate-tiles` 预览（仅 `bbox_crs=EPSG:3857` 行为改变）；建任务失败路径新增退还。
- **错误提示链路**：用户主动取消不再弹「网络异常」并保留 `CanceledError`；其余 4xx/5xx 分支不变。
- **下载/回注文件命名**：`GeorefStudio` 留空输出名时改为使用服务端名（此前恒为 `georef.*`）。
- **跨域响应头**：新增 4 个 `Access-Control-Expose-Headers` 条目，不改变鉴权与 CORS 白名单语义。
- **瓦片解码**：单波段源由「整任务失败」变为「灰度转 RGB 成功」。
- **文档**：README / CHANGELOG / 中英 README / 前后端结构树 / download-service.md 收敛到 V3.7.28，并把「HF 不挂下载路由」的错误表述改为事实。
- **未触及**：坐标往返算法与 `.georef.json` v1 契约、在线统计口径、瓦片纠偏（`/proxy/*` 仍不在本仓）。

---

## 解决方案

- **归并策略**：CHANGELOG 只保留一条 V3.7.28（五个分组），10 篇过程日志保留原文件名与正文不改写，作为追溯链；归并日志（本文件）由 `v3729` 更名为 `v3728` 以匹配最终版本。
- **缺陷 2 方案对比**：① 前端先转 4326 再发（放弃后端自洽，estimate 与 tasks 两处都要改）；② 后端估算入口统一归一化（单点收敛）。选 ②，前端只补 `bbox_crs` 透传。
- **缺陷 15 方案对比**：① 把告警塞进 JSON 响应体（TIFF 是二进制流，需改双段响应或加 header 之外的通道）；② CORS 声明 `expose_headers`（一行配置，符合 HTTP 语义）。选 ②。
- **缺陷 18 方案对比**：① 加 `DOWNLOAD_ROUTER_ENABLED` 环境闸（新增配置 key，且默认关闭会让线上下载功能直接 404——前端已按 HF 地址调用）；② 保持代码现状、把文档改成事实。选 ②，并把「HF 是否开放」显式留给部署方决策（合规判断权在用户，不在 Agent）。

---

## 性能指标

未实测。缺陷 2 只多一次坐标换算（纯算术，微秒级）；缺陷 3 的回收是 O(已删任务数) 的字典 pop；缺陷 13 的 `try/except` 在正常 RGB 瓦片上零成本（异常路径才付出代价）；缺陷 16 把「整读」改成「限量读」，反而降低峰值内存。

---

## 测试方案

**Agent 已执行**

| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 后端语法 | `.venv/Scripts/python.exe -m py_compile`（`domains/tiles/{download,georef,infra}/*.py` + `app.py`） | 通过 |
| 后端全量导入 + 路由不变量 | `.venv/Scripts/python.exe scripts/check_app_import.py` | 通过：`import app` OK、**135 条路由**、无 `/proxy/*` 与 `/tiles/*` 中转 |
| 后端全量单测 | `.venv/Scripts/python.exe -m unittest discover -s tests -q` | **218 passed / 0 failed**（修复前后各跑一次，均通过） |
| 缺陷 13 根因复现 | `.venv` 内用 Pillow 生成 64×64 灰度 PNG → `MemoryFile` 打开 → `dataset.colormap(1)` | 复现 `ValueError: NULL color table`（证明原 `if colormap is not None` 分支永远走不到） |
| 缺陷 2 回归 | 直接调用 `_normalize_bbox` + `_estimate_tile_count`（3857 范围 `[12680000,4080000,12683000,4082000]`，z17） | 修复前 **1** 片 → 修复后 **70** 片；归一化 bbox `[113.90638, 34.38043, 113.93333, 34.39526]`，与等价 4326 输入一致 |
| 前端类型 | `npx vue-tsc --noEmit` | 0 错误 |
| 前端 lint | `npx eslint`（9 个改动/新增文件） | 0 问题 |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py --verbose` | `OK V3.7.28 · README 三处 + CHANGELOG 一致，版本表 3 行` |
| 结构树 | `python Scripts/CheckStructureTree.py` | `800 条目 / 800 文件 · 漏登记 0 · 幽灵条目 0` |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | 全通过（catalog 164 key · 前端 VITE_ 13 个） |
| 域依赖 | `python Scripts/CheckDomainDeps.py` | `TOTAL: 0` |
| 范式组件 | `python Scripts/CheckVueParadigm.py` | 76 个组件全部通过 |
| UI 约定 | `python Scripts/CheckUiConventions.py` | 通过（select 19=、内联 svg 63↓、硬编码色值 **976↓** 基线 990） |
| 平台红线 §11.2 | 两条扫描（Grep，覆盖 `backend/` `deploy/` `frontend/src/` `.github/`） | 仅命中已知假阳性 `maxRayDistance`（含 `xray` 子串，体积云 raymarch 参数）；`deploy/.env` 生产基线未被破坏 |

**待用户实机验证**

1. 顶栏功能菜单 → 「影像坐标往返」：确认面板三段式正常、框选后 estimate 文案出现；**输出名留空**导出，确认文件名形如 `georef_<底图>_1024.png` 而不是 `georef.png`。
2. 回注一张宽高比被 AI 改过的图，确认面板出现「构图变化」内联警示（验证 CORS `expose_headers` 生效，需跨域环境即线上部署）。
3. 下载面板：范围坐标系切 `EPSG:3857` 后框选，确认「预计瓦片数」不再是 1。
4. 下载面板选「前端可视化」传输模式，任务完成后点「取消」，确认提示为「已取消」而非「网络异常」。
5. 用灰度瓦片源（单波段、无调色板）试一次下载，确认任务成功而非 failed。
6. 坐标往返全链路：导出 PNG → 外部编辑 → 回注 GeoTIFF，确认自动加载进 TOC 并缩放到该范围。

---

## 变更文件清单

**版本归并与文档**

| 文件 | 说明 |
|---|---|
| `Docs/Guide/CHANGELOG.md` | 两条合并为单条 V3.7.28（五个分组 + 归并说明 + 11 篇日志链接） |
| `README.md` | 三处版本号；版本表合并重复行并补 V3.7.26；功能表挂载口径 |
| `Docs/README_EN.md` | 三处版本号；版本表 3 行；挂载口径 |
| `Docs/Guide/backend-structure.md` | 版本号 + 挂载口径 |
| `Docs/Guide/frontend-structure.md` | 清掉 `MapDownloader` / `MyDownloadTasks` 的「HF 404」过期注释 |
| `Docs/Architecture/download-service.md` | 版本、双模式契约、CORS 契约、基址、运维与缺陷表 |
| `backend/README.md` | 路由组数（15 → 17）、能力归属、georef 说明 |
| `deploy/.env`、`deploy/.env.example`、`deploy/.env.local`、`backend/config/catalog.py` | 内部迭代号 → V3.7.28 |
| `Docs/TODO/2026-12-11-download-backend-restore-enhance-plan.md`、`Docs/TODO/2026-12-11-geotiff-ai-roundtrip-plan.md` | 同上 |
| `Docs/LLM_record/26-12/2026-12-11/2026-12-11-v3728-batch-consolidation.md` | 本日志（由 `v3729` 更名） |

**代码修复（三轮累计）**

| 文件 | 说明 |
|---|---|
| `backend/domains/tiles/download/tile_engine.py` | 单波段瓦片 colormap 异常兜底（缺陷 13） |
| `backend/domains/tiles/download/download.py` | 估算前归一化 4326、`forget_task_metadata`、`_estimate_tile_count` 坐标系防御、建任务失败退还预扣（缺陷 2/3/6/17） |
| `backend/domains/tiles/download/task_scheduler.py` | TTL 清理后同步回收进程内缓存（缺陷 3） |
| `backend/domains/tiles/download/download_task.py` | `_utc_now` → `_now_beijing`（缺陷 12） |
| `backend/domains/tiles/__init__.py` | 包说明改为实际布局、删除死导出、补 `throttle.py`、挂载口径（缺陷 4/18） |
| `backend/domains/tiles/georef/router.py` | 接入限流、限量读上传（缺陷 5/16） |
| `backend/domains/tiles/georef/throttle.py` | 新增：export/restore 频率闸 |
| `backend/app.py` | CORS `expose_headers`（缺陷 15）、头注释挂载口径（缺陷 18） |
| `backend/scripts/check_app_import.py` | 头注释与三处说明的挂载口径（缺陷 18） |
| `backend/tests/test_download_quota_estimate.py`、`backend/tests/test_georef_throttle.py` | 新增回归（3 + 5 项） |
| `frontend/src/api/backend/client.ts` | 放行 `CanceledError`、删除死代码 `parseBlobError`（缺陷 1/7） |
| `frontend/src/api/download.ts` | `apiEstimateTileCount` 增 `zoom` / `bboxCrs` |
| `frontend/src/domains/common/data-import/stores/useDownloadStore.ts` | 双模式状态与估算透传 |
| `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | 输出名留空回落（缺陷 14）、免 token 底图恢复（缺陷 9） |
| `frontend/src/domains/common/data-import/utils/basemapTemplate.ts` | 空令牌模板判为不可下载（缺陷 9） |
| `frontend/src/domains/ol/components/MapDownloader.{ts,vue}` | 层级模式文件名、解码失败回落、色值令牌化 |
| `frontend/src/assets/theme.css` | 新增 `--state-*` 令牌 |

**暂存区原有、本次仅审查未改**：`backend/api/{statistics,realtime_stats}.py`、`backend/tests/test_online_presence.py`、`frontend/src/domains/common/{shell,user}/**`、`frontend/src/app/**`、`frontend/src/locales/**`、`frontend/public/ShareData/**`、`.github/traffic.json`、10 篇过程日志。

---

## 遗留与风险

1. **`/api/georef/*` 与 `/api/download/*` 在 HF 上是可达的**（`app.py` 无条件挂载）。这是本版按事实修正文档的结果，不是新增行为。**是否在 HF 开放属平台政策决策，需用户确认**；若要关闭，必须加环境闸（新增配置 key + `.env` 基线），不能靠文档约束。
2. **限流是进程内计数**：`georef/throttle.py` 与 `realtime_stats.py` 的 ping 节流都依赖单进程。`deploy/Dockerfile` 的 `start.sh` 当前无 `--workers`，改多 worker 需换共享存储。
3. **`CheckStructureTree.py` 只校验前端结构树**：`backend-structure.md` 无自动门禁，本轮 `georef/throttle.py` 等后端条目为手工登记；建议后续加「后端新增 `.py` 必须出现在 backend-structure.md」的弱校验。
4. **HEAD 里已有 V3.7.30 / V3.7.32 / V3.7.34 的注释残留**（`useWeatherData.ts`、`WeatherChartPanel.*`、`TopBar.vue`、`category-electronic.ts`、`useBasemapLayerBootstrap.ts`）。这些是历史批次借用过的内部迭代号，属既有噪声、不在本批范围，未改动；正式版本号以 README 为准。
5. **`download.py` 的 `list_tasks_before()` 无调用方**：保留为任务库查询能力，未删除。
6. **`frontend/public/ShareData/河南大学金明校区/Henu_动漫风格.tif`（7.6MB）**：本批新增并登记进 `manifest.json`，是坐标往返的示例产物。仓库体积增加 7.6MB 且会进入 Pages 产物，若只是本地验证用，建议后续移出仓库或压缩；本轮未擅自删除。
7. **10 篇过程日志内部仍写 V3.7.29–V3.7.37**：按归并口径保留原文不改写，CHANGELOG 与 README 已说明其为内部迭代号。
8. **`_load_live_session_rows_sync` 仍硬编码 `timedelta(hours=4)`**：`statistics.py` 已引入 `SESSION_EXPIRE_HOURS`，该函数未同步（行为一致，仅口径重复），属既有小漂移，未在本次合并任务中改。

---

## 零散修补（L1）

### 2026-12-11 14:45 · HF 全栈部署的 LFS 规则路径错位

- **症状**：V3.7.28 推送后 `sync-to-huggingface` 的 `Track large binaries with LFS` 步骤失败：`以下二进制文件未走 LFS，HF 会拒收` → `frontend/public/ShareData/河南大学金明校区/Henu_动漫风格.tif`。
- **根因**：该 job 的 `hf_deploy` 由 `git archive` 生成，仓库根是**源码仓布局**，ShareData 位于 `frontend/public/` 之下；但规则照搬了「推送静态 dist」job 的裸 `ShareData/**`（那个 job 的根才是 ShareData 的父目录）。于是 `.tif` 既不命中路径规则、也不命中任何扩展名规则 → 裸 blob → 自家兜底校验拦下。
- **验证**（临时仓复现，不触碰项目仓历史）：同一文件下 `git lfs track "ShareData/**"` 的 `git diff --cached --numstat` 为 `-  -`（裸 blob，与线上报错一致）；改用 `*.tif` + `frontend/public/ShareData/**` 后为 `3  0`（LFS 指针，含 `oid` / `size`）。
- **改动**：`.github/workflows/deploy.yml`（+12 −1）——全栈 job 增加 `*.tif` / `*.tiff`，`ShareData/**` 改为 `frontend/public/ShareData/**` 并注明两种布局的差异；静态 dist job 同步补 `*.tif` / `*.tiff` 兜底。
- **刻意不做**：**没有**把 LFS 规则写进仓库根的 `.gitattributes`。本仓约定是「LFS 只在部署 job 内启用」，仓库里所有既有二进制（png / wasm / woff2）都是裸 blob；若在 `.gitattributes` 里声明 LFS，而 `actions/checkout` 未开 `lfs: true`，构建拿到的是 131 字节指针，会同时污染 GitHub Pages 产物与 HF 静态站。
- **遗留**：`Henu_动漫风格.tif` 仍以裸 blob 形式存在仓库并随 Pages 发布（7.6MB，合法但属体积浪费）。若确认只是本地验证产物，删除文件 + 回退 `manifest.json` 条目即可彻底消除该依赖。
