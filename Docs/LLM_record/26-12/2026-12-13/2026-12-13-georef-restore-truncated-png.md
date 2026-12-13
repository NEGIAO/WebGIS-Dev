# 坐标回注上传图被截断的识别与无损修复（V3.7.38）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 14:20
- **任务等级**：L2（常规 · Bug 修复：后端解码容错 + 错误语义分流 + 回归单测）

---

## 一、问题分析

### 1.1 现场日志

```
POST /api/georef/restore HTTP/1.1" 400
domains.tiles.georef.georef_engine - ERROR - 回注图片解码失败（13306273 字节，模式=RGB）
  File "PIL/PngImagePlugin.py", line 188, in read
    length = i32(s)
struct.error: unpack_from requires a buffer of at least 4 bytes ... (actual buffer size is 0)
OSError: image file is truncated
```

### 1.2 核心症状

用户上传 13.3 MB 的 4K PNG 回注，后端 400，前端提示「**无法解析上传图片（仅支持 PNG / JPEG / WebP）**」。

### 1.3 根本原因（三段式）

1. **PIL 层**：`Image.open()` 只读文件头，能拿到 `size`/`mode`（日志里 `模式=RGB` 已证明头是好的）；`ImageOps.exif_transpose(opened)` 触发 `load()` 真正解码，读到块流 EOF 即抛 `OSError: image file is truncated`。
2. **业务层**：`restore_geotiff()` 的 `except Exception` 把该异常与「真正不支持的格式」合并处理，统一 `raise ValueError(_UNSUPPORTED_IMAGE_MSG)` —— **错误语义被抹平**。
3. **排查层**：`logger.exception` 虽有堆栈，但对外只回显统一文案，用户/前端无从知道「该重新导出文件」而不是「该换格式」。

### 1.4 排除项（已实测确认）

| 假设 | 验证方式 | 结论 |
|---|---|---|
| 前端二次编码导致截断 | 读 `GeorefStudio.ts`：`formData.append('image', file, file.name)` 直传原始 `File` | ❌ 排除 |
| 后端限量读截断 | `router.py`：`await image.read(_MAX_UPLOAD_BYTES + 1)`，13.3 MB < 32 MB | ❌ 排除 |
| 上传体积超限 | 同上，未触发 413 | ❌ 排除 |
| 平台输出的 PNG 结构异常 | 用块遍历脚本检查桌面上的 3 个同类 PNG（10.8 MB / 8.3 MB / 7.5 MB） | 三者均含完整 IHDR…IDAT…IEND，**结构正常**；故障文件是另一个 13.3 MB 文件，本机未留存 |

**结论**：故障文件本身字节流不完整（AI 平台输出未写完，或浏览器下载中断）。这类文件在浏览器里能正常显示（解码器容错），但 PIL 严格校验会拒绝——这正是「用户看着图是好的，后端却说不行」的成因。

---

## 二、修改内容

### 2.1 新增 PNG 块流结构预检

`backend/domains/tiles/georef/georef_engine.py` 新增 `_inspect_png_truncation(image_bytes)`：

```python
def _inspect_png_truncation(image_bytes: bytes) -> Tuple[bool, Optional[bytes], str]:
    """返回 (是否被截断, 修复后的字节或 None, 人读的细节描述)"""
```

按 PNG 规范遍历 `长度(4) + 类型(4) + 数据 + CRC(4)`，分三种结局：

| 情形 | 判定 | 处置 |
|---|---|---|
| 走到 `IEND` | 完整 | 原样交给 PIL |
| 块流在边界结束但无 `IEND` | 仅缺结束标记，**像素数据齐全** | 追加标准 IEND → **无损修复** |
| 某块声明长度 > 剩余字节 / 尾部不足 8 字节 | **真实数据缺失** | 拒绝，并报出「哪个块声明多少、实际多少」 |

### 2.2 解码链路接入

在 `restore_geotiff()` 的 `Image.open()` **之前**调用预检：

- 可修复 → `logger.warning` 记录「缺少 IEND，已无损补齐」，用修复后的字节继续解码；
- 不可修复 → `raise ValueError(f"{_TRUNCATED_IMAGE_MSG}（{detail}）")`，不进 PIL。

同时在解码 `except` 中增加 `truncated` 关键字二次兜底：结构预检通过、但 zlib 像素流提前结束时同属截断，不能报成格式不支持。

### 2.3 错误文案分流

新增 `_TRUNCATED_IMAGE_MSG`，用户侧只给一句结论与动作：

> 上传的图片不完整，请检查后重新上传

块级细节（哪个块、声明多少字节、实际多少）**只写服务端日志**，不随响应回显——既避免响应文案冗长，也符合「内部实现细节不外泄」的既有约定。与既有 `_UNSUPPORTED_IMAGE_MSG`（「仅支持 PNG / JPEG / WebP」）严格区分。

经核对 `api/backend/client.ts` 的响应拦截器会把 blob 错误体的 `detail` 解析并写入 `error.message`，面板 `catch` 直接展示 `error.message`，**无需改前端即可把新文案呈现给用户**。

### 2.4 为何不做 `LOAD_TRUNCATED_IMAGES` 静默抢救

`ImageFile.LOAD_TRUNCATED_IMAGES = True` 能让解码「成功」，但缺失的行会被填零，而 GeoTIFF 仍按**完整地理范围**写入——等于交付一张「上半部正常、下半部黑带」的图，且四角坐标校验依然通过，用户极难察觉。对坐标往返这类要求范围守衡的功能，**静默产出错图比失败更危险**。故只对可证明无损的 IEND 缺失做修复。

---

## 三、修改原因与影响范围

- **原因**：错误语义被抹平导致用户无法自救（按提示换格式必然无效）；同时缺 IEND 这种可无损修复的情形本不该失败。
- **影响范围**：仅 `/api/georef/restore` 的上传图解码入口。不改变 PNG/JPEG/WebP 的正常解码路径、alpha 保留逻辑、范围守衡计算与导出链路。
- **兼容性**：JPEG/WebP 与非 PNG 字节不参与预检（`startswith(PNG 签名)` 才进入），行为与修复前完全一致。

---

## 四、解决方案与判定流程

```mermaid
flowchart TD
    A["POST /api/georef/restore<br/>image_bytes"] --> B{"PNG 签名?"}
    B -- 否 --> P["交 PIL 常规解码<br/>（JPEG / WebP 路径不变）"]
    B -- 是 --> C["_inspect_png_truncation<br/>按块遍历"]
    C --> D{"走到 IEND?"}
    D -- 是 --> P
    D -- "否，但块流在边界结束" --> E["追加 IEND<br/>无损修复"]
    E --> P
    D -- "某块长度超出剩余字节" --> F["ValueError(_TRUNCATED_IMAGE_MSG<br/>+ 块名/声明/实际字节)"]
    P --> G{"解码抛错且含 truncated?"}
    G -- 是 --> F
    G -- 否 --> H["正常写出 GeoTIFF<br/>（范围守衡 + alpha 保留）"]
    F --> I["400 + 可操作文案<br/>→ 前端 error.message 展示"]
```

---

## 五、性能指标

未实测（新增开销为一次内存块遍历，仅解析 8 字节块头并跳过数据，对 13 MB 文件为 O(块数) 级别，远小于随后必然发生的解码与栅格写入）。

---

## 六、测试方案

### Agent 已执行

| 检查 | 命令 | 结果 |
|---|---|---|
| 新增回归单测 | `cd backend; .venv/Scripts/python.exe -m pytest tests/test_georef_restore_truncated.py -q` | **5 passed** |
| 相关回归 | `pytest tests/test_georef_restore_alpha.py tests/test_georef_zoom_fallback.py -q` | **12 passed** |
| 后端全量 | `pytest -q` | **315 passed, 10 subtests passed** |
| 手动场景 1（缺 IEND） | 构造 64×64 RGB PNG，去掉末 12 字节 IEND 后回注 | 日志「已无损补齐后解码」→ 产出 17,098 字节 GeoTIFF，`size=64×64, count=3, crs=True, transform.a=1.5625`（=100/64，范围守衡） |
| 手动场景 2（IDAT 断裂） | 同一 PNG 截半后回注 | 按预期拒绝：`图片数据不完整（文件被截断）……（数据块 IDAT 声明 12363 字节，实际仅 6169 字节）` |
| 文档门禁 | `python Scripts/CheckDocumentation.py` | 后端结构树 119/119，漏登记 0 |

单测覆盖点：完整图不误判、缺 IEND 补齐后回注且分辨率守恒、IDAT 断裂拒绝且文案**不含**「仅支持 PNG」（防回归到旧误导文案）、尾部不足块头同样拒绝、非 PNG 不参与预检。

### 待用户实机验证

1. 用上次失败的 13.3 MB 图片重试：应返回 400 且提示「上传的图片不完整，请检查后重新上传」（不再提示换格式，也不再附带块级细节）。
2. 重新从 AI 平台下载同一张图后回注：应正常产出 GeoTIFF 并自动加载到地图、登记 TOC。
3. 用桌面上已验证正常的 `城市道路网络图_4K高清重建_RGBA_v2.png`（10.8 MB）回注：应与修复前一致（透明背景仍被识别）。

---

## 七、变更文件清单

- `backend/domains/tiles/georef/georef_engine.py`：新增 `_TRUNCATED_IMAGE_MSG`、`_PNG_SIGNATURE` / `_PNG_IEND`、`_inspect_png_truncation()`；`restore_geotiff()` 接入结构预检与截断文案分流。
- `backend/tests/test_georef_restore_truncated.py`：**新增** 5 例回归。
- `Docs/Guide/backend-structure.md`：登记新测试文件。
- `Docs/Guide/CHANGELOG.md`、`README.md`、本日志：版本 V3.7.38 收口。

---

## 八、遗留与风险

1. **未取得故障原文件**：本机只留有三个结构正常的同类 PNG，13.3 MB 的故障文件未留存，故「AI 平台输出未写完」与「浏览器下载中断」两种成因无法最终二选一。二者在本次修复下处理一致（均判为数据缺失并给出重取指引），不影响结论。
2. **JPEG 截断未覆盖**：本次只做 PNG 块流预检。JPEG 被截断时 PIL 同样抛 `truncated`，已由解码阶段的 `truncated` 关键字兜底归入 `_TRUNCATED_IMAGE_MSG`，但拿不到「哪个块缺多少」的细节。
3. **不提供强制抢救开关**：若后续确有「宁可要半张图也要出结果」的场景，可加显式参数（如 `allow_truncated=1`）并在响应头标注，默认仍拒绝。
4. 前端未改动：错误文案依赖 `api/backend/client.ts` 的 blob 错误解析链路，该链路已存在且经本任务核对；若将来调整该拦截器，需回归本提示的可达性。
