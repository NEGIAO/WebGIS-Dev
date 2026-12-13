# 瓦片下载恢复与增强方案（L3）

> 状态：**已批准并实施完成**（2026-12-11；实施记录见 [`../LLM_record/26-12/2026-12-11/2026-12-11-restore-tile-download.md`](../../LLM_record/26-12/2026-12-11/2026-12-11-restore-tile-download.md)）
> 日期：2026-12-11
> 预期版本：V3.7.28 → V3.7.28
> 任务等级依据：跨模块恢复整个后端域 + 新增双模式与可选重采样 + 前端面板改造 + 门禁 + 结构树/版本/日志全流程，符合 L3「跨模块重构 / 目录调整」。
>
> **已确认决策（2026-12-11 用户问答）**：
> 1. 分辨率口径 = **中心纬度地面分辨率**（与历史一致）
> 2. 前端 = **前后端一起做**（本次同步加层级模式 UI）
> 3. 门禁 = **方案 A**（从 `check_app_import.py` 禁令移除 `/api/download`）
> 4. 重采样 = **可选开关**（见决策 4）

---

## 一、需求与判定

用户需求（原话要点 + 2026-12-11 调整）：

1. 恢复被移除的瓦片下载后端逻辑，恢复配额与下载。
2. 支持两种模式：
   - **指定分辨率**：按 3857 公式，根据范围求出目标分辨率对应瓦片层级，请求层级**实际分辨率必须优于用户要求**（如用户要 5m，请求层级优于 5m/px）；**是否重采样到目标分辨率为可选开关**。
   - **指定瓦片层级**：按用户给定 z，请求范围内所有该层级瓦片，合并、写入坐标并进入裁剪任务。
3. **重采样可选**（用户调整）：
   - **开启**：将「优于/接近用户指定分辨率的瓦片原始分辨率」**重采样到用户目标分辨率**再写出。
   - **关闭**：直接请求原始瓦片分辨率，把「优于目标分辨率的瓦片」原样写入 GeoTIFF（不重采样，保留更高精度）。
   - 无论开关，请求的瓦片层级与瓦片数完全相同——重采样只影响写出环节，不影响请求量。
4. **裁剪可选**：无论是否裁剪，都请求范围内所有涵盖瓦片并合并（请求量相同）；裁剪仅多一步后端处理，减少传输给用户的数据量。
5. 面向**本地功能**，不受 HF 后端限制约束——瓦片合并/裁剪是本地计算而非代理，历史版本已长期运行无误。

**合规判定（依据 Force_command §11）**：本功能用 `httpx` 直接请求第三方瓦片 URL 后在本地用 `rasterio` 合成 GeoTIFF，**不属于** §11.1 禁止的代理 / VPN / 隧道 / 浏览器自动化 / 验证码对抗 / 反向 SSH / 运行时下载执行 / 防休眠 / 开放代理配置中的任何一项。用户亦明确「合并裁剪不是代理」。**结论：不触碰平台红线，可实施。** 恢复范围严格限定为下载子域，**不恢复** `/proxy/*`、`/tiles/*` 纠偏与直通代理（那才是中转路由）。

---

## 二、Git 历史溯源（只读核查事实）

| 提交 | 版本 / 日期 | 事件 |
|---|---|---|
| `a26543c51` | V3.1.0 | 首次新增在线地图下载面板 |
| `b560d9777` | — | 后端瓦片下载代码聚合 |
| `4a701dad7` | V3.6.4 · tag `tile-download-last` | 下载域最后完整版 |
| `1b7319174` | V3.6.5 · 2026-09-15 | **删除** `backend/domains/**`（28 文件）+ `external_proxy.py`，迁出 HF |
| `ba5704a33` | V3.6.18 · 2026-10-16 | 在 `tiles-full-v3.6.18` 分支整域恢复 |
| `cdeb517a7` | 2026-10-16 | 新增分支指南，标注「禁止部署到 HF」 |

**关键发现**：当前 main（V3.7.28）在 V3.6.5 迁移时**只删了后端下载域**，其余配套全部保留：

- ✅ `backend/pyproject.toml`：`rasterio / numpy / httpx / sqlmodel / apscheduler` 全部在册
- ✅ `backend/api/auth/quota.py`：`estimate_download_cost / _consume_api_quota_sync / _refund_api_quota_sync / get_user_quota_snapshot_sync` 签名与下载代码调用**完全一致**
- ✅ `backend/api/auth/routes.py:1497`：`/api/auth/download-quota/estimate` 端点仍在
- ✅ 配置 key：`DOWNLOAD_OUTPUT_DIR / DOWNLOAD_TASK_DB_PATH / DOWNLOAD_TASK_TTL_MINUTES / DOWNLOAD_ALLOW_PRIVATE_HOSTS` 已在 `.env.example` + `catalog.py` + `.env` 登记
- ✅ `core/net_guard.py`（SSRF 单点）仍在，`config` 包导出 `get_str/get_int/get_bool`
- ✅ 前端全套保留：`api/download.ts`、`useDownloadStore.ts`、`MapDownloader.ts/.vue`、`MyDownloadTasks.ts/.vue`、i18n `mapDownload.*`（`locales/{zh-CN,en-US}/misc.ts`）

**结论**：恢复风险主要不在兼容性，而在「恢复哪些文件」与「双模式 + 可选重采样的算法增强」。

---

## 三、现状与需求差距分析

| 能力 | 历史实现 | 需求 | 差距 |
|---|---|---|---|
| 请求范围全部瓦片并合并 | ✅ `build_geotiff_from_tiles` | ✅ | 无，直接复用 |
| 分辨率→层级（优于要求） | ✅ `resolution_to_zoom` 用 `ceil` | ✅ | 无，直接复用 |
| **可选重采样到目标分辨率** | ❌ 缺失（仅原生分辨率写出） | ✅ 必须 | **核心增强点** |
| 指定瓦片层级模式 | ❌ 缺失（仅分辨率入参） | ✅ 必须 | **新增** |
| 裁剪可选 | ✅ `clip_geotiff_to_bbox` | ✅ | 无，直接复用 |
| 配额预扣 + 多退少补 | ✅ 完整 | ✅ | 无，直接复用 |
| 任务进度 / 取消 / TTL 清理 | ✅ 完整 | ✅ | 无，直接复用 |
| 前端层级模式 UI | ❌ 缺失（仅分辨率输入） | ✅ 必须 | **新增** |

---

## 四、关键设计决策

### 决策 1：恢复范围——只恢复下载子域，不恢复代理

恢复文件（从 `tiles-full-v3.6.18` 原样取回，最小集，共 10 个）：

```
backend/domains/__init__.py
backend/domains/tiles/__init__.py            # PEP 562 懒加载；仅 download 导出会被触发
backend/domains/tiles/infra/__init__.py
backend/domains/tiles/infra/http_headers.py  # 浏览器兼容出站头（中性表述，合规）
backend/domains/tiles/infra/net_guard.py     # 转接 core/net_guard 的 shim
backend/domains/tiles/download/__init__.py
backend/domains/tiles/download/download.py
backend/domains/tiles/download/download_task.py
backend/domains/tiles/download/tile_engine.py
backend/domains/tiles/download/task_scheduler.py
```

**不恢复**：`routes_passthrough.py`、`routes_rectify.py`、`proxy_shared.py`、`rectify/**`、`cache_cleanup.py`、`_router.py`——全部属于 `/proxy/*`、`/tiles/*` 中转，是红线禁项。app.py **不挂** `tiles_router`。

> 依赖说明：`download.py` 仅依赖 `infra.net_guard.is_disallowed_host`（转接 core 单点）与 `infra.http_headers`，**不依赖任何代理路由**；瓦片由 `httpx` 直连模板 URL 抓取。恢复最小集自洽。

### 决策 2：双模式 API 参数（互斥二选一）

`POST /api/download/tasks` 请求体在保留 `resolution_m` 的基础上新增 `zoom`、`resample_to_target`：

| 字段 | 类型 | 模式 | 说明 |
|---|---|---|---|
| `tile_url_template` | str | 共用 | 必填，含 `{z}{x}{y}` |
| `bbox` | float[4] | 共用 | 必填 |
| `bbox_crs` | str | 共用 | 默认 EPSG:4326 |
| `clip_to_extent` | bool | 共用 | 默认 false，**可选裁剪** |
| `resolution_m` | float | 分辨率模式 | 期望地面分辨率（m/px），>0.3 |
| `zoom` | int | 层级模式 | 指定瓦片层级，0–22 |
| `resample_to_target` | bool | 分辨率模式 | 默认 **false**；true 时才重采样到 `resolution_m` |

- 校验：`resolution_m` 与 `zoom` **必须恰好提供一个**；两者都给或都不给 → 400。
- 层级模式忽略 `resample_to_target`（始终保留原生分辨率）。
- 向后兼容：前端现有面板只发 `resolution_m`（默认不重采样），行为可控；API 新增字段均有默认值，旧客户端不破坏。
- `_estimate_tile_count` / `GET /estimate-tiles` 同步支持 `zoom` 入参。

### 决策 3：分辨率模式——选层级算法（复用历史）

口径统一为**中心纬度处的地面分辨率**（与历史 `resolution_to_zoom` 一致）：Web Mercator 地面分辨率 = 平面分辨率 × cos(lat)。

设 `R0 = 40075016.686 / 256 ≈ 156543.03`（z=0 赤道平面分辨率，m/px），中心纬度 `lat`：

1. **选层级**：`z = ceil(log2( R0 × cos(lat) / resolution_m ))`，clamp 到 [0, 22]。
   - 该 z 的实际地面分辨率 `R0×cos(lat)/2^z ≤ resolution_m`，即**优于或等于**期望（数值更小 = 精度更高）。`ceil` 保证不劣于要求。
2. **请求并合并**：请求 z 层范围内所有瓦片，拼成 3857 GeoTIFF（原生平面分辨率 `R0/2^z`）。

### 决策 4：可选重采样（用户调整的核心）

在**分辨率模式**下，合并完成后按 `resample_to_target` 分流：

- **`false`（默认）**：不重采样，直接写出原生 GeoTIFF。瓦片原始地面分辨率优于 `resolution_m`，用户得到更高精度产物。
- **`true`**：将原生 GeoTIFF 重采样到目标分辨率：
  - 目标平面分辨率 `target_res = resolution_m / cos(lat)`（对应地面正好 `resolution_m`）。
  - 因 z 更精细，`target_res ≥ 原生平面分辨率`，为**降采样**，方向正确。
  - 用 `rasterio.warp.reproject`（`Resampling.bilinear`）重采样，保持 CRS=EPSG:3857、范围不变，仅改分辨率与像元尺寸。
  - 重采样在裁剪**之前**执行。

> 两种选择的瓦片请求量、瓦片数、配额消耗完全相同——重采样只影响写出环节。

### 决策 5：层级模式算法

1. `z = zoom`（用户指定，不推导），忽略 `resample_to_target`。
2. 请求 z 层范围内所有瓦片，拼成 3857 GeoTIFF（原生分辨率，**不重采样**）。
3. **可选裁剪**：同决策 6。

> 两模式的瓦片请求量都由「范围内涵盖的瓦片」决定，与是否裁剪、是否重采样无关——符合用户「请求数据量相同」的描述。

### 决策 6：裁剪可选（复用历史）

- `clip_to_extent=true` 时调用 `clip_geotiff_to_bbox` 按精确 4326 bbox 裁到用户范围，减少传输量。
- 裁剪在重采样之后执行，按最终分辨率取精确 bbox。

### 决策 7：门禁脚本处理（已选方案 A）

`backend/scripts/check_app_import.py` 的 `FORBIDDEN_PATH_PREFIXES` 含 `/api/download`，恢复后门禁会失败。方案 A：

- 从 `FORBIDDEN_PATH_PREFIXES` 移除 `/api/download`，保留 `/proxy/*`、`/tiles/*`。
- 加注释说明「下载为本地计算非代理，HF 部署侧须不挂 download_router」。
- 同步修正脚本头注释与结尾 print 文案（去掉「无 /api/download」的断言描述）。
- 不动红线 9 生产基线三项配置。

### 决策 8：配额与任务生命周期（复用历史）

- 提交时按估算瓦片数（两模式统一走 `_estimate_tile_count`）预扣，成功后按实际下载瓦片数多退少补，失败/取消退还——**沿用历史实现，不重写**。
- TTL、进度、取消、任务列表全部沿用历史实现。
- `init_download_task_db` 在 lifespan 中调用；`start_task_cleanup_scheduler` / `shutdown_task_cleanup_scheduler` 挂 lifespan。

---

## 五、前端改造（用户确认：前后端一起）

前端面板**全套已保留在 main**，本次只做增量改造，不重写：

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/common/data-import/stores/useDownloadStore.ts` | 新增 `mode` ref（`'resolution' \| 'zoom'`，默认 `resolution`）、`zoomLevel` ref（默认 14）、`resampleToTarget` ref（默认 false）；`buildTaskPayload` 按 mode 二选一发 `resolution_m` 或 `zoom`，附带 `resample_to_target`；`updateEstimatedTileCount` 按 mode 传参；watch 依赖加 `mode`/`zoomLevel` |
| `frontend/src/api/download.ts` | `apiEstimateTileCount` 支持第三参 `zoom`（层级模式走 `zoom` 参数），`apiDownloadCreateTask` 注释更新 |
| `frontend/src/domains/ol/components/MapDownloader.vue` | 分辨率输入区上方加「模式切换」单选（分辨率 / 瓦片层级）；层级模式显示 z 输入框，分辨率模式保留现有输入 + 新增「重采样到目标分辨率」勾选框；绑定 store 新字段 |
| `frontend/src/domains/ol/components/MapDownloader.ts` | watch 估算依赖加 `mode`/`zoomLevel`（现有 watch 在 217 行监听 bbox+resolutionM） |
| `frontend/src/locales/{zh-CN,en-US}/misc.ts` | `mapDownload.*` 增补：模式切换、层级输入、重采样开关的 label/hint 文案（中英双语） |

UI 规范遵循项目现有令牌体系：不引组件库、去描边 + 双层投影、`pointer: coarse` 触屏档、`@lucide/vue` 图标（禁 emoji）、`z-index` 用 `--z-*` 令牌。

---

## 六、文件交互与数据流（Mermaid，架构变更强制项）

```mermaid
flowchart TD
    FE["前端 MapDownloader / useDownloadStore"] -->|POST /api/download/tasks| API["download.py 路由层"]
    FE -->|GET /estimate-tiles| EST["_estimate_tile_count"]
    API -->|互斥校验 resolution_m / zoom| V{"模式判定"}
    V -->|resolution_m| RES["resolution_to_zoom<br/>ceil 选层级（优于要求）"]
    V -->|zoom| LVL["直接使用指定 z"]
    RES --> RANGE["bbox4326_to_tile_range<br/>求范围全部瓦片"]
    LVL --> RANGE
    RANGE --> FETCH["tile_engine.build_geotiff_from_tiles<br/>httpx 直连瓦片 + rasterio 合并"]
    FETCH --> RS{"resample_to_target?"}
    RS -->|true 且分辨率模式| RE["warp.reproject<br/>降采样到目标分辨率"]
    RS -->|false 或层级模式| CLIP
    RE --> CLIP{"clip_to_extent?"}
    CLIP -->|是| CROP["clip_geotiff_to_bbox<br/>按精确 bbox 裁剪"]
    CLIP -->|否| DONE
    CROP --> DONE["输出 GeoTIFF → /tasks/{id}/file"]
    API -->|预扣/退还| QUOTA["api/auth/quota.py<br/>download-quota"]
    API -->|任务落库| DB["download_task.py<br/>SQLite downloadtask"]
    SCHED["task_scheduler.py<br/>TTL 清理"] --> DB
```

---

## 七、实施步骤（批准后执行）

1. **恢复最小集**：从 `tiles-full-v3.6.18` checkout 决策 1 列出的 10 个文件（只读历史 → 写入工作区）。
2. **后端算法增强**：
   - `tile_engine.py`：新增 `resample_geotiff_to_resolution()`；`build_geotiff_from_tiles` 增加 `zoom` 与 `resample_to_target` 入参。
   - `download.py`：请求模型加 `zoom` + `resample_to_target` + 互斥校验；`_process_download_task` 按模式与重采样开关分流；`_estimate_tile_count` 支持 `zoom`；`estimate-tiles` 端点加 `zoom` 参数。
   - 新增函数一律带「功能 / 参数 / 返回 / 核心逻辑」注释。
3. **后端接线**：`backend/app.py` 加 import + lifespan 内 `init_download_task_db()` / `start_task_cleanup_scheduler()` + shutdown + `include_router(download_router)`。**不挂** `tiles_router`。
4. **门禁**：按决策 7 调整 `check_app_import.py`。
5. **前端增量改造**：按第五节表格逐文件改造 + 双语 i18n。
6. **验证**：
   - 后端 `python scripts/check_app_import.py`（import 冒烟 + 路由断言）
   - 后端 `python -m py_compile` 全部改动文件
   - 前端 `vue-tsc --noEmit`、`eslint`、结构树门禁
   - **本地端到端**（用户实机）：起本地后端 + 前端，分别提交：① 分辨率模式（5m，重采样关）② 分辨率模式（5m，重采样开）③ 层级模式（z=14）④ 裁剪开/关对比。核验输出 GeoTIFF 分辨率、尺寸、裁剪范围、配额扣减。
7. **收尾**：结构树同步（backend + frontend）、版本号 V3.7.28（README 三处 + CHANGELOG）、L3 日志（按 §6 写全章节）、交接块。

---

## 八、测试方案（Agent 已执行 vs 待用户实机）

| Agent 可执行（方案阶段已完成 / 实施后补） | 待用户实机（实施后） |
|---|---|
| Git 历史只读溯源 ✅ | 本地起后端 `uvicorn app:app --port 7860` + 前端 dev |
| 代码依赖 / 签名 / 配置登记核查 ✅ | 分辨率模式重采样关（如 5m）：核验输出分辨率优于 5m、未重采样 |
| 后端 import 冒烟 / py_compile（实施后） | 分辨率模式重采样开（如 5m）：核验输出地面分辨率 = 5m |
| 前端 vue-tsc / eslint / 结构树门禁（实施后） | 层级模式（如 z=14）：核验瓦片数与合并尺寸 |
| 门禁脚本（实施后） | `clip_to_extent=true/false` 对比输出尺寸与传输量；配额预扣/退还核验 |

---

## 九、影响范围、风险与遗留

**影响文件**：
- 后端新增：`backend/domains/tiles/**`（10 文件）
- 后端修改：`backend/app.py`、`backend/scripts/check_app_import.py`、`backend/backend-structure.md`
- 前端修改：`useDownloadStore.ts`、`api/download.ts`、`MapDownloader.vue`、`MapDownloader.ts`、`locales/{zh-CN,en-US}/misc.ts`、`frontend-structure.md`（若涉及文件增删）
- 文档：README（三处版本）、CHANGELOG、本篇日志

**风险**：
- 大范围高分辨率下载瓦片数巨大——沿用历史上限，本次不加新限流。
- 重采样 bilinear 插值——对影像类瓦片合适；用户可后续要求切换 `Resampling.nearest`。
- 层级模式瓦片数由 z 与 bbox 决定，z 过大可能巨量——前端需给 z 合理上限（22）并提示。
- 端点安装依赖：`rasterio` 在部分本地 Python 环境缺失——需用户本地 `pip install -e backend/` 或 venv。

**遗留**：
- 独立下载节点（`gis.negiao.cn`，前端 `VITE_DOWNLOAD_SERVICE_URL`）路径不在本次范围；本次仅本地后端同源路径。用户可在前端配置中将基址指向本地后端即可走新功能。

---

## 十、DoD 清单（实施阶段逐项核对）

- [ ] 代码改动完成，遵守分层与单一职责（新增逻辑独立文件/函数）
- [ ] 新增函数有完整注释（功能/参数/返回/核心逻辑）
- [ ] 后端 `check_app_import.py` 通过
- [ ] 后端改动文件 `py_compile` 通过
- [ ] 前端 `vue-tsc --noEmit` / `eslint` 通过
- [ ] 结构树同步（backend + frontend `*-structure.md`）
- [ ] 版本号 README 三处 + CHANGELOG
- [ ] L3 日志按 §6 写全章节（含 Mermaid 图审查）
- [ ] 未执行任何 Git 写操作
- [ ] 平台红线自查（红线 1–8 与 9 两条命令）全绿
- [ ] 输出交接块
