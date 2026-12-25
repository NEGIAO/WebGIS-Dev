# Pillow Dependabot #188（CVE-2026-137940）可达性复核、低成本防御加固与处置留痕（2026-12-25）

- **日期与时间**：2026-12-25（UTC+8）
- **等级判定**：**L2**（按 [`Docs/Force_command.md`](../../../Force_command.md) 判定：低成本后端解码入口加固 + 回归测试 + 当日审计日志 + 版本与结构文档同步；不升级/降级 Pillow、不更换图片库、不改业务语义、不触碰 `deploy/.env` 与 `frontend/public/cesium`、不触碰 HF Space 红线、严禁 `git push` 及 GitHub UI/API 操作）
- **对应版本**：`V3.7.54`（当前基线 `README.md` 为 `V3.7.52`、`Docs/Guide/CHANGELOG.md` 首条为 `V3.7.53`，本次顺手对齐 `README.md` 三处并递增至 `V3.7.54`）

---

## 1. 任务目标与验收标准

### 1.1 告警背景
- **Dependabot `#188`**：Pillow `ImageMath` 整数除法/取模硬件异常（`CVE-2026-137940` / `GHSA-rr9w-vmjp-9cg9`），严重程度 **Moderate**，影响范围 `pillow <= 13.0.0`。
- **当前锁定版本**：`backend/uv.lock` 锁定 `pillow==13.0.0`（`backend/pyproject.toml` 声明 `pillow>=11.3.0`），运行时实测 `PIL.__version__ == "13.0.0"`，默认 `PIL.Image.MAX_IMAGE_PIXELS == 89478485`。
- **上游状态**：当前**无修复版**，Dependabot 无法开启升级 PR。

### 1.2 验收标准
1. **可达性复核留证**：全仓检索 `ImageMath`、`Image.eval`、`PIL.ImageMath` 及动态导入，确认生产代码零命中并记录检索命令与结果；盘点后端所有 Pillow 与图片/栅格上传解码入口。
2. **低成本防御加固（不改业务语义）**：
   - 在 `backend/domains/tiles/georef/georef_engine.py` 显式锁定 `Image.MAX_IMAGE_PIXELS = MAX_IMAGE_EDGE * MAX_IMAGE_EDGE`（`8192 * 8192 = 67_108_864`）；
   - 为全部 3 处 `Image.open(...)` 添加显式 `formats` 解码器白名单（上传回注 `("PNG", "JPEG", "WEBP")`，瓦片探测额外兼容 `.gif` 底图 `("PNG", "JPEG", "WEBP", "GIF")`）；
   - 为 `_probe_zoom_valid` 在像素读取/转换前增加 `MAX_PROBE_TILE_EDGE = 4096` 尺寸门禁；
   - 在 `backend/domains/tiles/georef/router.py:_read_embedded_metadata` 显式专项捕获 `Image.DecompressionBombError` 并转 `ValueError`（→ HTTP 400）。
3. **回归测试**：新增 `backend/tests/test_georef_pillow_hardening.py`（使用良性最小样本/畸形头，不构造真实漏洞利用样本），验证格式白名单、像素上限、畸形 TIFF/损坏图片与超限头返回 400 而非 500、瓦片探测解码前拦截且保留 `.gif` 兼容性。
4. **告警处置留痕**：明确记录无修复版现状、上游修复后升级触发条件与 GitHub UI dismiss 建议文案（仅建议，是否操作由用户决定，Agent 不替用户在 GitHub 操作）。
5. **禁改边界**：不修改 `backend/pyproject.toml`、`backend/uv.lock`、`deploy/.env`、`frontend/public/cesium/**`；不更换图片库；不执行 `git push`。
6. **验证与同步**：后端全量 `pytest`、`check_app_import.py`、仓库 8 项一致性门禁与 HF Space 红线扫描全部通过；同步 `Docs/Guide/backend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/CHANGELOG.md` 与 `README.md` 三处。

---

## 2. 可达性复核证据

### 2.1 全仓检索命令与结果

1. **`ImageMath` / `Image.eval` / `PIL.ImageMath`（排除文档与 vendored Cesium）**
   ```powershell
   git grep -n -i -E "ImageMath|Image\.eval|PIL\.ImageMath" -- . ":!Docs/*" ":!README.md" ":!frontend/public/cesium/*"
   ```
   - **结果**：**0 命中**（`EXIT=1`）。
   - **说明**：若不排除 `Docs/*` 与 `README.md`，仅命中审计文档/CHANGELOG/README 中对 `ImageMath` 的文字说明；若不排除 `frontend/public/cesium/*`，仅命中 `frontend/public/cesium/Cesium.js:9321` 的 JS 属性方法 `(e.image)?s.image=e.image.evaluate(s):s.image=void`（与 Pillow 无关）。

2. **动态导入与反射调用检查**
   ```powershell
   git grep -n -E "importlib|__import__|getattr\s*\(\s*PIL|eval\s*\(" -- backend Scripts ":!backend/tests/*"
   ```
   - **结果**：无任何与 PIL / `ImageMath` 相关的动态导入或求值：
     - `Scripts/CheckConfigRegistry.py:158`：`ast.literal_eval(default_arg)`（静态配置字面量解析）；
     - `Scripts/tests/test_maintenance_gates.py`：门禁脚本测试；
     - `backend/scripts/check_app_import.py`：无依赖环境导入自检脚本；
     - `backend/tests/*` 中仅测试用 `importlib.import_module("domains.tiles.georef.router")` 与 `__import__("datetime")` / `__import__("fastapi")`。

3. **全部 `PIL` 子模块与传递依赖检查**
   ```powershell
   git grep -n -E "(import|from)\s+PIL|PIL\.|eval\(" -- "*.py" ":!backend/tests/*"
   ```
   - **结果**：生产/脚本全仓仅使用 `PIL.Image`、`PIL.ImageOps`、`PIL.PngImagePlugin`（无 `ImageMath`、`ImageChops`、`ImageFilter`、`ImageDraw`、`ImageFont` 等）：
     - `backend/domains/tiles/georef/georef_engine.py:31`：`from PIL import Image, ImageOps, PngImagePlugin`
     - `backend/domains/tiles/georef/router.py:26`：`from PIL import Image`
     - `backend/domains/tiles/download/tile_engine.py:611`：`from PIL import Image`
     - `Scripts/BenchmarkBackend.py:38`：`from PIL import Image`（开发期基准脚本）
     - `frontend/scripts/images_to_webp.py:3`：`from PIL import Image`（离线资源转换脚本）
   - **传递依赖核查**（`importlib.metadata.distributions()`）：`backend/.venv` 中**无任何第三方包**依赖 Pillow，Pillow 仅为 `webgis-backend` 直接依赖。

**可达性结论**：`CVE-2026-137940` 涉及的 `PIL.ImageMath` 在本仓库**完全不可达（零调用、零动态导入、零表达式求值路径）**，无须停工报告或紧急替换图片库。

### 2.2 后端 Pillow 与图片/栅格上传入口盘点

| # | 位置 | 入口/用途 | 既有防护 | 识别缺口与处置 |
|---|---|---|---|---|
| 1 | `backend/domains/tiles/georef/router.py:160` | `POST /api/georef/restore` → `_read_embedded_metadata`（用户上传 PNG/JPEG/WebP） | 32 MiB 限量读（413）、MIME 白名单（剥离参数）、PNG/JPEG/WebP 魔数校验（400）、`BoundedSemaphore(2)`、按主体频率限制、异常转 `ValueError`→400（不回显细节） | 缺显式 `formats=ALLOWED_PIL_FORMATS`；缺 `Image.DecompressionBombError` 专项捕获（原落入泛化异常记 `logger.exception` 并误导提示补传 `.georef.json`）→ **本轮补齐** |
| 2 | `backend/domains/tiles/georef/georef_engine.py:675` | `restore_geotiff`（用户上传 PNG/JPEG/WebP） | PNG 截断预检、解码前 `MAX_IMAGE_EDGE = 8192` 校验、`DecompressionBombError`→400、64 KiB 有界 zlib 流校验、`Exception`→400、`MemoryError`/`KeyboardInterrupt` 透传 | 缺显式 `formats=ALLOWED_PIL_FORMATS`；未显式收紧全进程 `Image.MAX_IMAGE_PIXELS`（默认 `89_478_485`，2× 错误阈值高达 178.9M 像元）→ **本轮补齐** |
| 3 | `backend/domains/tiles/georef/georef_engine.py:381` | `_probe_zoom_valid`（上游瓦片字节探测） | SSRF 护栏、`MAX_TILE_BYTES = 8 MiB` 上限、`except Exception: pass`→`False` | 缺显式 `formats=PROBE_TILE_PIL_FORMATS`（需包含 `"GIF"` 以兼容 `category-terrain.ts` 中 10 个 `maps-for-free.com` `.gif` 图层）；调用 `getchannel`/`convert`/`getextrema` 前缺瓦片尺寸门禁 → **本轮补齐（`MAX_PROBE_TILE_EDGE = 4096`）** |
| 4 | `backend/domains/tiles/georef/georef_engine.py:508-512` | `_compose_exported_png_sync` | 纯编码写盘（内部 rasterio numpy 数组 → `Image.fromarray` + `PngImagePlugin.PngInfo` → PNG） | 无不可信图片解码 → **无需改动** |
| 5 | `backend/domains/tiles/download/tile_engine.py:611-624` | `_write_tile_array` | 仅对 `rasterio.io.MemoryFile` 已解码数组调用 `Image.fromarray(...).resize(...)` | 无 `Image.open` / `ImageMath`（且该文件已 846 行近 850 行上限）→ **无需改动** |
| 6 | `backend/api/crs.py` + `backend/core/crs_service.py` | `POST /api/geo/raster/reproject`（GeoTIFF 上传） | **不使用 Pillow**（纯 `rasterio`/GDAL + `pyproj`）；ASGI + 分块 100 MB 上限（413）、TIFF/BigTIFF 魔数 + 固定 `driver="GTiff"`（400）、输入 100M 像元/32 波段/输出 16.7M 像元上限、`RasterioError`/`ValueError`/`CRSError`→400、并发信号量 + 15s→503 | 防护完备 → **无需改业务代码**（仅新增畸形 TIFF IFD 回归用例） |
| 7 | 非运行时脚本与测试 | `Scripts/BenchmarkBackend.py:38,55`、`frontend/scripts/images_to_webp.py:3`、`backend/tests/*` | 不进入生产运行时且零 `ImageMath` | **无需改动** |

---

## 3. 选定防御加固方案

仅针对上述 4 个低成本缺口做最小必要加固，保持原有业务与格式兼容语义不变：

1. **`backend/domains/tiles/georef/georef_engine.py`**（需保持总行数 `<= 850`）：
   - 新增 `MAX_IMAGE_PIXELS = MAX_IMAGE_EDGE * MAX_IMAGE_EDGE`（`67_108_864`）并执行 `Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS`（使 Pillow 错误阈值从默认 178.9M 收紧到 134.2M，告警阈值从 89.5M 收紧到 67.1M；业务层面 `restore_geotiff` 仍在像素解码前硬拒 `width > 8192` 或 `height > 8192`）；
   - 新增 `MAX_PROBE_TILE_EDGE = 4096`、`ALLOWED_PIL_FORMATS = ("PNG", "JPEG", "WEBP")`、`PROBE_TILE_PIL_FORMATS = ("PNG", "JPEG", "WEBP", "GIF")`；
   - `_probe_zoom_valid` 改用 `Image.open(..., formats=PROBE_TILE_PIL_FORMATS)`，并在任何通道/极值解码前校验 `0 < width <= 4096` 与 `0 < height <= 4096`；
   - `restore_geotiff` 改用 `Image.open(..., formats=ALLOWED_PIL_FORMATS)`。
2. **`backend/domains/tiles/georef/router.py`**：
   - 导入 `ALLOWED_PIL_FORMATS`、`MAX_IMAGE_EDGE`；
   - `_read_embedded_metadata` 改用 `Image.open(..., formats=ALLOWED_PIL_FORMATS)`，并专项捕获 `Image.DecompressionBombError` 转为面向用户的超限 `ValueError`（→ HTTP 400）。
3. **回归测试 `backend/tests/test_georef_pillow_hardening.py`**：
   - 覆盖 `Image.MAX_IMAGE_PIXELS` 锁定值、`/api/georef/restore` 上传 TIFF/畸形 TIFF/损坏 PNG·JPEG·WebP 返回 400（带/不带 sidecar）、直调引擎/元数据读取拒 TIFF、超限 `12000x12000` 良性 PNG 头返回 400、`_probe_zoom_valid` 拒 TIFF 与 `5000x5000` PNG（且未触发 `getextrema`）并兼容纯色 GIF、`/api/geo/raster/reproject` 畸形 TIFF IFD 返回 400。

---

## 4. 告警处置留痕（Dependabot #188）

- **当前状态**：`pillow==13.0.0`（`backend/uv.lock`），上游尚无修复版本，**不升级到不存在版本、不降级、不更换图片库**。
- **可达性与现有纵深防护**：全仓 `ImageMath` / `Image.eval` 零命中；后端仅用 `PIL.Image` / `ImageOps` / `PngImagePlugin`；所有不可信图片/瓦片入口已收口格式白名单、大小上限、像素/边长门禁与异常捕获。
- **上游修复版升级触发条件**：当 Pillow 上游发布修复 `CVE-2026-137940`（`GHSA-rr9w-vmjp-9cg9`）的正式版本（如 `>13.0.0`），且 Dependabot 开启对应升级 PR（或 PyPI / GHSA 公布 patched version）时，按 `Docs/Force_command.md` §6 执行五步只读核查并在用户授权后升级 `backend/uv.lock`（必要时同步提高 `backend/pyproject.toml` 最低版本约束）。
- **GitHub UI Dismiss 建议（仅建议，是否操作由用户决定，Agent 不替用户在 GitHub 操作）**：
  - Reason 选择：**`Vulnerable code is not actually used`**
  - Comment 建议文案：
    ```text
    ImageMath is not used anywhere in this codebase (zero hits); backend only uses PIL.Image/ImageOps/PngImagePlugin; no patched Pillow release available yet, will upgrade when fixed.
    ```

---

## 5. 改动文件清单

- **新增**：
  - `Docs/LLM_record/26-12/2026-12-25/2026-12-25-pillow-dependabot-188-audit-and-hardening.md`
  - `backend/tests/test_georef_pillow_hardening.py`（良性样本/畸形头回归，新增 20 个测试项）
- **修改（后端加固）**：
  - `backend/domains/tiles/georef/georef_engine.py`（`824` 行，`<= 850`：锁定 `Image.MAX_IMAGE_PIXELS = 8192 * 8192`、增加 `MAX_PROBE_TILE_EDGE = 4096` 与 `ALLOWED_PIL_FORMATS` / `PROBE_TILE_PIL_FORMATS` 白名单、两处 `Image.open` 接入白名单与探测尺寸门禁）
  - `backend/domains/tiles/georef/router.py`（`441` 行：`_read_embedded_metadata` 接入 `formats=ALLOWED_PIL_FORMATS` 并专项捕获 `Image.DecompressionBombError`）
- **修改（文档与版本）**：
  - `Docs/Guide/backend-structure.md`（登记 `test_georef_pillow_hardening.py`）
  - `Docs/Guide/project-structure.md`（登记本日志，`2026-12-25/` 由 17 篇更新为 18 篇）
  - `Docs/Guide/CHANGELOG.md`（顶部新增 `V3.7.54`）
  - `README.md`（三处同步至 `V3.7.54`，版本演进表恒定 3 行：`V3.7.54` / `V3.7.53` / `V3.7.52`）

*核实未改动：`backend/pyproject.toml`、`backend/uv.lock`、`deploy/.env`、`frontend/public/cesium/**`。*

## 6. 实测验证结果

### 6.1 Automated Verified
- **后端全量测试**（`cd backend; uv run python -m pytest -q`）：**747 passed, 4 warnings, 24 subtests passed in 8.29s**（较基线 `727 passed` 新增 20 项回归用例，exit 0）。
- **后端全量导入与路由断言**（`cd backend; uv run python scripts/check_app_import.py`）：`[OK] import app 通过（桩三方：无）`、`[OK] 路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`（exit 0）。
- **仓库 8 项一致性门禁**：
  - `CheckStructureTree.py --quiet`：文档条目 `1032(968 唯一)` / 磁盘文件 `1032(968 唯一)` / 漏登记 `0` / 幽灵条目 `0` / 同名计数漂移 `0`（exit 0）
  - `CheckDocumentation.py --quiet`：后端结构树 `197/197` / TODO 索引 `46/46` / 漏登记 `0` / 幽灵条目 `0`（exit 0）
  - `CheckConfigRegistry.py -q`：配置登记门禁全部通过（exit 0）
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`（exit 0）
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过（exit 0）
  - `CheckUiConventions.py`：`z-index=0 / select=0 / svg=12 / hex=172`（exit 0）
  - `CheckVersionConsistency.py`：`OK V3.7.54 · README 三处 + CHANGELOG 一致，版本表 3 行`（exit 0）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（`georef_engine.py=824`，`router.py=441`）（exit 0）
- **HF Space 平台红线自查**（`Force_command.md` §5.2 等价 Python 正则扫描 `backend/`、`deploy/`、`frontend/src/`、`.github/`）：`REDLINE_TOTAL_HITS=39 NON_XRAY=0`（全部为已知假阳性 `xRay`），`BAD_ENV_LINES=[]`。
- **禁改边界核查**（`git diff --name-only` / `git status --short`）：仅包含上述 6 个修改文件与 2 个新增文件；未改动 `backend/pyproject.toml`、`backend/uv.lock`、`deploy/.env`、`frontend/public/cesium/**`。

### 6.2 Needs Real-Device / Manual Verification
- **GitHub Security UI Dismiss 决策**：由用户决定是否按第 4 节建议理由（`Vulnerable code is not actually used`）与备注手动 dismiss Dependabot `#188`。
- **远端推送**：未执行 `git push`，由用户审阅后自行推送。

## 7. 遗留与风险

- **Dependabot `#188` 仍保持 open（直至用户决定是否 Dismiss 或上游发布修复版）**：属上游未发布补丁导致的等待状态，非代码缺陷。
- **未执行 `git push` 及 GitHub UI/API 操作**：严格遵守仓库红线与任务要求。
