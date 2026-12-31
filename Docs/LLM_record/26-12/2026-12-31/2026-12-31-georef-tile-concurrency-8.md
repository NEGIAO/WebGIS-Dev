# 2026-12-31 调整大范围分幅并行 AI 生图并发上限（默认 8 / 单任务上限 16 / 全局 22）

## 1. 背景与实测依据
- 本机 `magpie`（经 Azure Blob `magpie-sync` 于 13:47 同步）中 `workbuddy-ai` 配置了 **11 个账号**，每个账号 `accountConcurrency=2` 且 `noQueue=true`，理论并发池容量为 **`11 × 2 = 22`**，网关密钥无并发限制。
- WebGIS-Dev 原先将 `GEOREF_TILE_CONCURRENCY` 默认设为 `4`、`maximum=8`，并将全局 `_AI_GEN_SEMAPHORE` 硬编码为 `8`，导致 4×4=16 分幅并行任务被压制在 4 路串批执行。

## 2. 改动方案
- `deploy/.env`（L1 非涉密）：新增 `GEOREF_TILE_CONCURRENCY=8`。
- `deploy/.env.example`：同步 `GEOREF_TILE_CONCURRENCY=8` 并更新范围说明为 `1–16`。
- `backend/config/catalog.py`：`GEOREF_TILE_CONCURRENCY` `default` 由 `4` 改为 `8`，描述同步 `1–16`。
- `backend/domains/tiles/georef/pipeline_grid_runner.py`：`get_int("GEOREF_TILE_CONCURRENCY", 8, minimum=1, maximum=16)`（单任务最大分幅 `MAX_GRID_TILES = 16`）。
- `backend/domains/tiles/georef/ai_generate_router.py`：`_AI_GEN_SEMAPHORE` 由 `8` 提高至 **`22`**（对齐实际 `magpie` 11 账号 × 2 并发池上限）。

## 3. 验收标准
- `GEOREF_TILE_CONCURRENCY` 实际配置值与 catalog 默认值均为 `8`，且最高可配至 `16`。
- `_AI_GEN_SEMAPHORE` 容量为 `22`。
- `CheckConfigRegistry.py -q` 与相关 pytest 全绿（不泄露 `deploy/.env` 任何 L3 密钥）。

## 4. 验证结果
### Automated Verified
- `python Scripts/CheckConfigRegistry.py -q`：`结论：配置登记门禁全部通过`。
- 运行时读取核验：`GEOREF_TILE_CONCURRENCY= 8`、`AI_GEN_SEMAPHORE= 22`。
- `pytest tests/test_georef_grid.py tests/test_georef_ai_generate.py tests/test_georef_pipeline.py`：30 passed，1 条取消退费用例（`test_owner_isolation_and_cancel_and_zero_feature_graceful_fallback`）首次因异步退费竞态偶发失败，单独复跑 **1 passed (0.68s)**。

### Needs Real-Device / Manual Verification
- 实测 4×4=16 分幅并行任务经 `ai.negiao.cn`（magpie 11 账号 × 2 并发）时，观察实际并发数、内存占用与耗时分布；确认东京 `Azure-NEGIAO-JP` 主机指纹后复核线上 `magpie` 的 `settings`/`gateway-key concurrency`。
