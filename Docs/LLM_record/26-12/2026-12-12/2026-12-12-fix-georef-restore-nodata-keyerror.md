# 2026-12-12 坐标回注 500：移除遗留的 `nodata` 响应头读取（V3.7.31 / L2）

> **版本归并说明（2026-12-12）**：按用户明确指令，本批暂存区改动统一归并为正式版本 **V3.7.29**。本文正文中的 V3.7.31 为开发期内部迭代号，**不代表已发布版本**（正式版本号一律以根 README 为准）；正文内容不改写，仅作追溯链。归并与 Code Review 记录见 [2026-12-12-v3730-batch-consolidation-and-review.md](./2026-12-12-v3730-batch-consolidation-and-review.md)。

## 日期与时间
2026-12-12 11:42

## 任务等级
L2（Bug 修复）。本修复并入当前工作区正在开发的 V3.7.31「透明底 PNG 回注保持 alpha」批次。版本登记由并行会话先行完成（README 三处 + CHANGELOG V3.7.31 已就位），本会话不另起版本号，仅在同一 CHANGELOG 条目内补记修复项与链接。

## 问题分析

### 核心症状
HF 后端日志 `POST /api/georef/restore` 返回 500，异常为 `KeyError: 'nodata'`，位置 `domains/tiles/georef/router.py:295`：

```
if result["nodata"] is not None:
   ~~~~~~^^^^^^^^^^
KeyError: 'nodata'
```

异常发生前引擎日志显示坐标回注本身成功：1024×1024 / 4 波段 / 全透明像元 96.8% / 范围偏差 0。即 GeoTIFF 已生成，失败点在**响应头组装**。

### 根本原因
V3.7.31 的 alpha 方案把透明背景改为「第 4 波段登记为 GDAL alpha（ColorInterp.alpha）」，`restore_geotiff()` 的返回值随之改成 `alpha_preserved` / `transparent_ratio` / `band_count`，不再返回 `nodata`。但 `router.py` 仍保留上一版 nodata 标记方案的响应头代码，用下标 `result["nodata"]` 读取已被删除的键，导致所有成功的 restore 请求在返回前必炸 500。

附带事实：`georef_engine.py` 中的 `NODATA_MARKER_CANDIDATES` 与 `_pick_nodata_marker()` 也是上一版方案的残留，当前无任何调用点；它们不是本次 500 的直接原因，按「不顺手扩大范围」原则本次不删除，见「遗留与风险」。

### 受影响模块
- 后端：`backend/domains/tiles/georef/router.py`（restore 响应头）
- 前端：坐标往返面板的「透明背景已保留」提示依赖 `X-Georef-Alpha-Preserved`，该提示因 500 永远不可见；前端代码本身无需改动
- 不受影响：`restore_geotiff()` 的写盘逻辑、范围守恒校验、alpha 波段登记

## 修改内容
1. 删除 `restore()` 中读取 `result["nodata"]` 并写 `X-Georef-Nodata` 的遗留代码块。
2. 修正紧邻的 `X-Georef-Alpha-Preserved` 注释：原注释称「4 波段 RGBA + 内部 mask」，实际实现是**4 波段 alpha 通道、不写 GDAL 内部 mask**（半透明值会被 1-bit mask 二值化，故刻意不用）。注释与实现对齐，避免后续排查再次被误导。
3. 在既有 `backend/tests/test_georef_restore_alpha.py` 追加 1 例 HTTP 层回归：用 FastAPI `TestClient` + 依赖覆盖打桩引擎返回，断言 restore 200、`X-Georef-Alpha-Preserved: 1`、且不再出现 `X-Georef-Nodata`。引擎原有的 5 例不改动。

## 修改原因
后端响应头层没有兼容旧返回契约的必要：引擎与路由在同一版本内一起交付，且前端已按新头 `X-Georef-Alpha-Preserved` 实现提示。保留 `result.get("nodata")` 只会维持一个永不生效的死分支，并继续传播「靠 nodata 猜透明」的旧认知。

## 影响范围
仅坐标往返的 restore 响应头；不改变 GeoTIFF 二进制内容、不改变配额（该端点按既定决策不扣配额）、不改变鉴权与限流。

## 解决方案

| 候选 | 评价 |
|---|---|
| `result.get("nodata")` 容错读取 | 能止住 500，但保留死契约与错误注释，后续维护者可能误以为 nodata 方案仍在生效 |
| 引擎补回 `nodata: None` 兼容键 | 把路由层的错误固化成引擎契约，污染 alpha 方案的返回结构 |
| **删除遗留响应头块 + 修正注释** | 与当前唯一实现一致，改动最小，诊断信息清晰 —— 采用 |

实施：改 `router.py` 的响应头组装段，并在既有 `test_georef_restore_alpha.py` 追加 1 例路由回归；不动引擎、不动前端。原有 5 例引擎测试仍覆盖 alpha 写盘正确性。

## 性能指标
未实测（纯错误路径修复，无性能相关改动）。

## 测试方案

### Agent 已执行
- 静态核对：`Grep nodata` 确认引擎已无 `nodata` 返回值、前端无 `X-Georef-Nodata` 消费点、仅 router 存在该读取。
- `git diff` 核对同批次未提交改动，确认 alpha 方案已由 `app.py` 把 `X-Georef-Alpha-Preserved` 加入 `expose_headers`。
- `backend/.venv/Scripts/python.exe -m pytest tests/test_georef_restore_alpha.py -q` → **6 passed**（本会话新增的路由回归 1 例通过，证明 500 路径已消失）。
- 门禁：`CheckConfigRegistry.py` ✅、`CheckVersionConsistency.py` ✅、`CheckDomainDeps.py` ✅、`CheckVueParadigm.py` ✅；`CheckStructureTree.py` ❌（归属见下）。

### 待用户实机验证
1. 重启后端（HF Space 重新部署或本地 uvicorn reload），调用 `POST /api/georef/restore` 上传一张带透明背景的 PNG + 对应 `.georef.json`。
2. 预期：HTTP 200，响应头含 `X-Georef-Alpha-Preserved: 1`，不再出现 `KeyError: 'nodata'`；下载得到的 GeoTIFF 为 4 波段且第 4 波段 `ColorInterp=alpha`。
3. 再上传一张不透明 PNG：HTTP 200，无 Alpha-Preserved 头，输出为 3 波段。

## 变更文件清单
- `backend/domains/tiles/georef/router.py` —— 删除遗留 nodata 响应头读取，修正 alpha 响应头注释。
- `backend/tests/test_georef_restore_alpha.py` —— 新增 HTTP 层响应头契约回归 1 例。
- `Docs/Guide/CHANGELOG.md` —— V3.7.31 条目补记本修复与日志链接（README 三处版本登记由并行会话完成，本会话未改）。
- 本日志 —— 问题分析、方案与验证记录。

## 遗留与风险
1. `georef_engine.py` 的 `NODATA_MARKER_CANDIDATES` / `_pick_nodata_marker()` 为死代码（无调用点）。本次未删除以避免与并行开发的 alpha 批次冲突；建议该批次收尾时一并清理。
2. 工作区存在大量其他未提交改动（移动端面板、GeoTIFF 加载、alpha 方案等）。本修复仅触碰 `router.py` 的 5 行，未代替其他批次做版本归并或冲突处理。
3. HTTP 回归用打桩引擎隔离路由层，只锁定响应头契约；真实 alpha 写盘仍由原有 5 例引擎测试与实机验证覆盖。

## 门禁结果
- `Scripts/CheckConfigRegistry.py` ✅（catalog 164 key / 前端 VITE_ 13）
- `Scripts/CheckVersionConsistency.py` ✅（V3.7.31 · README 三处 + CHANGELOG 一致，版本表 3 行）
- `Scripts/CheckDomainDeps.py` ✅（0 跨域依赖）、`Scripts/CheckVueParadigm.py` ✅（76 组件）
- `Scripts/CheckStructureTree.py` ❌：文档 800 / 磁盘 801，漏登记 `frontend/src/domains/cesium/composables/dataImport/rasterNoData.ts`。该文件属并行开发的 V3.7.31 alpha 批次，非本会话产出；按「禁止越权扩大范围」未代改结构树，需该批次负责会话补录。
- 平台红线自查：禁项模式串只命中 `maxRayDistance` / `raymarch` 等 Cesium 体积云已知假阳性；`deploy/.env` 生产基线三项均无命中 ✅。
- Git 写操作：未执行任何 Git 写操作 ✅。
