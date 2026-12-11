# GeoTIFF ↔ PNG 坐标往返（AI 影像编辑适配层）

- **日期与时间**：2026-12-11 11:23 ~ 11:55
- **任务等级**：L3（新增后端子域与 3 端点 + 前端 API/工具/面板 + 功能菜单与 SidePanel 接线 + 结构树/版本/日志全流程）
- **方案文档**：[`Docs/TODO/2026-12-11-geotiff-ai-roundtrip-plan.md`](../../../TODO/2026-12-11-geotiff-ai-roundtrip-plan.md)（已批准）
- **参考文章**：`D:\Dev\GitHub\NEGIAO.github.io\Pages\Note\md\geotiff-ai-georeference-roundtrip.md`
- **版本**：V3.7.29 → V3.7.30

---

## 问题分析

**核心症状**：用户希望框选地图范围、指定底图后导出适合生图模型输入的 PNG，在外部平台编辑后再无损恢复地理坐标；本平台此前只有 `/api/download/*` 的 GeoTIFF 下载，没有任何 PNG 剥离/坐标回注能力。

**根本原因**：PNG/JPEG 的元数据体系里没有「地理」语义维度；GIS 准入需要 CRS + 仿射变换，二者都在 GeoTIFF 的 IFD 标签里。AI 多模态模型看到/输出的只是 `H×W×C` 张量，地理语义在输入端被丢弃、输出端无从恢复。

**受影响模块**：后端 `domains/tiles/*`、`app.py`；前端 `api/`、`domains/common/shell/{TopBar,SidePanel}`、`app/HomeView` 与 `useHomePanels`、`domains/common/data-import/{components,utils}`、`domains/ol/components/MapDownloader.ts`、双语 i18n；文档结构树/版本/日志。

**方案选型（用户 2026-12-11 问答确认）**：
1. L3 方案批准实施；
2. 元数据双通道：PNG 内嵌 `tEXt` + 可选 `.georef.json`；
3. **导出与还原均不计费**（覆盖原推荐口径）；
4. UI 入口 = TopBar 功能菜单，面板 = SidePanel 独立面板（不是 TOC 页签）。

---

## 修改内容

1. **后端 `domains/tiles/georef/`（4 文件）**：`router.py` 提供 `GET /estimate`、`POST /export`、`POST /restore`；`georef_engine.py` 实现自动选 z、精确裁剪、lanczos 降采样、PNG tEXt 注入、现算分辨率回注与四角自检；`metadata.py` 定义 v1 sidecar 契约与范围校验。`app.py` 挂载 `georef_router`。
2. **自动分辨率策略**：`target_res = max(width_m,height_m)/max_edge` → `resolution_to_zoom()` ceil 选层级 → 超 64 片逐级降 z → 输出长边 `min(max_edge, 原生长边)`，永不放大；过低分辨率（<256px）直接 400。
3. **坐标回注**：`sx = width_m / W_actual`、`sy = height_m / H_actual`；`Affine(sx,0,x0,0,-sy,y0)` + WKT 写 GTiff（LZW + TILED）；像素不做任何重采样；回读断言四角偏差 < 1e-6；宽高比偏差 >2% 返回警告头。
4. **前端入口链**：TopBar 功能菜单「影像坐标往返」→ `emit('open-georef')` → `HomeView.openGeorefPanel()`（强制切回 OL，因 `ExtentPicker` 依赖 `provide('olMap')`）→ `useHomePanels.openSidePanelTab('georef')` → `SidePanel.vue` 懒加载独立面板。
5. **面板与工具**：新增 `GeorefStudio.vue/.ts`（三段式向导）、`api/georef.ts`、`georefTransfer.ts`、`basemapTemplate.ts`；`MapDownloader.ts` 改从共用工具取模板解析；双语 i18n 补 `topbar.georefStudio` 与 `georef.*`。
6. **元数据双通道**：导出 PNG 内嵌 `georef` tEXt 并生成 sidecar；还原优先 sidecar、回落 tEXt；外部平台重编码导致 tEXt 丢失时，UI 提示补传 JSON。
7. **文档收尾**：结构树（前端 800/800、后端 georef 子树）、README 三处版本、CHANGELOG、本篇日志与方案文档决策更新。

### 文件交互图

```mermaid
flowchart LR
    M["TopBar 功能菜单"] --> H["HomeView.openGeorefPanel<br/>切回 OL"] --> S["SidePanel 'georef'"] --> P["GeorefStudio.vue/.ts"]
    P --> E1["GET /api/georef/estimate"] --> G["georef_engine.plan_export"]
    P --> E2["POST /api/georef/export"] --> T["tile_engine 拼装+裁剪"] --> PNG["PNG+tEXt + .georef.json"]
    PNG --> AI["外部平台编辑（不接入 API）"]
    AI --> E3["POST /api/georef/restore"] --> GT["无损回注 GeoTIFF + 四角自检"]
```

---

## 修改原因

为生成模型能力提供**坐标适配层**：把不可控的图像内容编辑与可验证的几何范围彻底解耦。用户只需在本平台导出 PNG、在任意有免费额度的平台编辑、再上传回注，即可得到可直接叠加、可参与空间分析的 GeoTIFF，而不必让模型理解「米」或坐标系。

---

## 影响范围

- 后端新增 3 个端点、4 个文件；不修改下载域任务库、配额链路、`/proxy/*` 与 `/tiles/*`；不改任何 env / 部署面 / 依赖。
- 前端新增 1 个独立面板与 3 个工具/API 文件；修改 TopBar、HomeView、useHomePanels、SidePanel、MapDownloader 的少量接线；无新增组件库。
- 功能免费：不消耗下载配额；防滥用依赖 `require_login`、SSRF 主机校验与 64 瓦片上限。

---

## 解决方案

新子域 **A 方案**（同步 export/restore）而非扩展下载任务：避免触碰刚恢复并已暂存的 `download.py`/任务库/调度器，无任务文件与 TTL 清理，元数据随响应返回。代价是 export 为单次较长请求，已用 64 瓦片上限与前端长超时收敛。

数学依据：正北向上、无旋转时仿射映射线性，**范围守衡是位置守衡的充要条件**；`W × sx_new == width_m` 一行断言即可拦住最常见的「照抄分辨率导致范围翻倍」错误。

---

## 性能指标

- 本次以功能正确性为主，未做基准测试。实测样例（北京 bbox `113.90,34.80,113.93,34.82`）：`max_edge=512` → z15 / 12 瓦片 / 输出 512×415；`max_edge=1024` → z16 / 42 瓦片 / 输出 1024×831。
- 导出等价于「下载 N 片瓦片 + 一次裁剪 + 一次可选 lanczos 降采样」，瓦片请求并发沿用下载域 `MAX_CONCURRENCY=10`。
- 回注为内存操作：1024² PNG → GeoTIFF 实测约 0.1s 量级，未做严格计时。

---

## 测试方案

**Agent 已执行**（本地假瓦片服务，非真实第三方瓦片源）：

- 后端 `py_compile`（`app.py` + georef 四文件）通过；`check_app_import.py` 通过（135 条路由，无 `/proxy/*`、`/tiles/*`）。
- 引擎级端到端：tEXt 与 sidecar 解析内容完全一致；编辑图 1024×831 → 768×512 回注后 `sx=4.351213`、`sy=5.299833`，`W×sx` 与 `H×sy` 分别等于 `width_m`/`height_m`，**四角偏差 `0.000000000`**，CRS=EPSG:3857，像素数组逐字节相同（MD5 `223ca09b9af61583a71e0719231b6563`）。
- API 级（TestClient + 假瓦片服务）：estimate 200、export 200（tEXt 长度 1016）、仅图片回注 200（返回 `image/tiff` 与 RFC5987 文件名）、图片+sidecar 回注 200、无元数据 JPEG 回注 400。宽高比变化触发 `X-Georef-Aspect-Warning`。
- 前端 `vue-tsc --noEmit` 0 错误；`eslint`（17 个改动文件）0 问题；范式组件门禁全通过；域依赖 0；配置登记全通过；结构树 800/800。
- **UI 棘轮门禁未通过**：硬编码色值 990 → 1005（+15），命中行全在 `HomeView.vue` / `LandingView.vue` / `NotFoundView.vue` 等**本次未改文件**；该漂移早于本任务（基线目录创建于 V3.7.25，后续提交引入色值未同步基线）。本次未改基线，也未新增任何十六进制色值（内联 `<svg>` 反而 65 → 63）。

**待用户实机验证**：

- 本地起后端 + 前端，从功能菜单打开面板，框选小范围并分别用 `max_edge=512/1024` 导出，检查 PNG 清晰度与文件体积。
- 用 Gemini Nano Banana / GPT / 千问 / 豆包 / 腾讯混元编辑 PNG（遵守提示词的无边框/不重构图约束），回传后检查 GeoTIFF 叠加位置。
- 测试「平台清除 tEXt → 补传 sidecar」与「宽高比被改变 → 警告提示」两条路径。
- 触屏设备（`pointer: coarse`）复查面板按钮 ≥40px 与横向溢出。

---

## 变更文件清单

**新增（后端 4）**：`backend/domains/tiles/georef/{__init__,router,georef_engine,metadata}.py`

**新增（前端 5）**：`frontend/src/api/georef.ts`、`frontend/src/domains/common/data-import/utils/{basemapTemplate,georefTransfer}.ts`、`frontend/src/domains/common/data-import/components/GeorefStudio.{vue,ts}`

**修改（后端 1）**：`backend/app.py`（import + include_router）

**修改（前端 10）**：`MapDownloader.ts`、`TopBar.vue/.ts`、`SidePanel.vue/.ts`、`HomeView.vue/.ts`、`useHomePanels.ts`、`locales/{zh-CN,en-US}/misc.ts`、`locales/{zh-CN,en-US}/ui.ts`

**修改（文档 5）**：`Docs/TODO/2026-12-11-geotiff-ai-roundtrip-plan.md`、`Docs/Guide/{frontend-structure,backend-structure,CHANGELOG}.md`、`README.md`、本篇日志

---

## 遗留与风险

- **外部平台重编码会丢 tEXt**：sidecar 是权威通道，但需用户多保存/补传一个文件；UI 已明确提示。
- **AI 加边框/改构图**：提示词已写硬约束，后端只做宽高比警告不阻断；几何仍按同范围拉伸，用户需目视复核。
- **导出请求较长**：64 瓦片上限 + 前端长超时；更大范围请走原下载面板。
- **免费通道**：按用户决策不扣配额，理论上可被用于无成本瓦片抓取；已有登录态、SSRF 与瓦片上限兜底，未额外限流。
- **UI 棘轮门禁既有漂移**：+15 硬编码色值来自本任务未改文件，需单独任务按基线规则收敛或更新，本次不顺手处理。
- **真实瓦片源未实机验证**：测试用本地假瓦片服务；第三方模板兼容性待用户实机确认。

---

## 交接块

- **本次版本**：V3.7.30（2026-12-11）
- **任务等级**：L3
- **一句话结论**：新增 `/api/georef/*` 与 SidePanel 独立向导，实现框选底图导出带坐标 PNG、外部编辑后无损回注 GeoTIFF；导出/还原免费，几何自检零偏差。
- **改动文件**：见「变更文件清单」
- **日志路径**：`Docs/LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md`
- **门禁结果**：`check_app_import` ✅（135 路由）/ `py_compile` ✅ / `vue-tsc` ✅ 0 错误 / `eslint` ✅ 0 问题 / `CheckStructureTree` ✅ 800/800 / `CheckConfigRegistry` ✅ / 域依赖 ✅ 0 / 范式组件 ✅ / UI 棘轮 ❌（既有基线漂移 +15，非本次改动）
- **待用户操作**：本地实机跑三种场景（导出 → 外部编辑 → 回注 / 补传 sidecar / 宽高比警告）；确认后自行执行 git add/commit（Agent 未做任何 Git 写操作）
- **遗留与风险**：真实瓦片源兼容性未实机验证；免费通道未额外限流；UI 棘轮基线漂移需单独任务处理
- **下一步建议**：先用一个小范围（≤64 瓦片）导出 512px PNG，确认 tEXt 与 sidecar 均可还原，再测 AI 编辑后的回注叠加精度

```
V3.7.30

summary:
新增 GeoTIFF ↔ PNG 坐标往返闭环，支持外部 AI 影像编辑后无损回注（L3）

1、- 后端新增 /api/georef/estimate、export、restore：自动选层级导出内嵌坐标 PNG，按实际像素数现算分辨率回注 GeoTIFF，四角偏差 0，不扣配额
2、- 前端 TopBar 功能菜单新增入口，SidePanel 接入独立三段式向导；补双语 i18n 与提示词模板，引导用户去免费生图平台处理
3、- 结构树、README 三处版本、CHANGELOG 与 L3 日志同步；门禁除既有 UI 棘轮基线漂移外全部通过
```
