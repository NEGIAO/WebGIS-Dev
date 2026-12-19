# 2026-12-19 V3.7.42 暂存区 Code Review、缺陷修复与版本统一

## 日期与时间

2026-12-19 12:30（UTC+8）

## 任务等级

L2 常规（暂存区 Code Review + 缺陷修复 + 文档/版本归并；Git 写操作 100% 归用户，本次全程只读 git，不暂存、不提交、不 reset）

## 任务目标与验收标准

按 [`Docs/Force_command.md`](../../../Force_command.md)：审查暂存区（HEAD=V3.7.41 之后 83 文件 / +6008 / −1467），修复潜在 Bug，把多次不规范 commit 信息整合为唯一版本 **V3.7.42**，同步文档与结构树，输出规范格式 commit message。

验收：

1. 全量审查暂存区，确认成立的缺陷最小改动修复；
2. 仓库全部门禁绿（含结构树、版本一致性）；
3. 前后端测试以最后一次编辑后的实际输出为准；
4. 版本 README 三处 + CHANGELOG 首条 + 版本表恒 3 行；
5. 未实机项归入「待用户确认」。

## 现状 / 根因与影响模块分析

暂存区由 3 批过程改动构成（过程日志）：

| 过程日志 | 内容 |
|---|---|
| `2026-12-19-multi-crs-import-normalization.md` | 多坐标系识别 / 本地 pyproj 解析 / 非原生 CRS 遮罩确认 / GeoTIFF 后端 rasterio 重投影；后端 `api/crs.py` + `core/crs_service.py` |
| `2026-12-19-large-file-overlay-confirm.md` | ≥50 MB 警告 / ≥200 MB 高危的大文件导入遮罩确认 |
| `2026-12-19-attribute-table-ui-fixes.md` | 属性表 UI/交互 Bug、`AccordionCard` 手风琴卡片、TOC/上传区/地图下载面板重构、符号模板净面/斜纹/网格重设计、Blender 风格相机取景 |

审查发现：

1. **后端阻塞事件循环（真缺陷）**：`/api/geo/raster/reproject` 与 `/api/geo/crs/resolve` 为 `async def`，却在协程内同步执行 `rasterio.warp.reproject`（CPU 密集，大影像可达数十秒）与 pyproj SQLite 查询，会冻结整个 FastAPI 事件循环（所有在线用户请求被卡住）。
2. **前端回归测试被暂存区改动打破（真缺陷，非「无关」）**：过程日志称 6 文件 13 例失败「与本次无关」，核实后其中 12 例（`tests/portrayal/*`）由暂存区的符号默认值/模板重设计引起：`DEFAULT_SYMBOL` 由 `strokeWidth 2 / fillOpacity 0.24` 改为 `1 / 0.72`、模板多边形不透明度 0.54–0.88、标注字号 13.5、`buildLabelVisibilityPatch` 未指定预设时随机抽取预设与字体、`forgePillLabel` 新增 `ctx.clip`/渐变。旧断言/Canvas 桩未同步。
3. 唯一与暂存区无关的失败：`tests/config/analyticsHashMode.test.ts`——`public/min-enhanced.js` 在 HEAD 即为 `hashMode: true`，且注释自相矛盾（「必须关闭」/「不能关闭，统计需要保持完整」）。属用户的统计口径决策，**本次不改动**，列入遗留。
4. 结构树漏登记 3 项：`AccordionCard.ts/.vue`、`blenderFrameCamera.ts`。
5. `detectCRS` 返回值由 `'4326'|'3857'` 改为 `EPSG:xxxx`，已核实唯一调用方（`geotiffLoader.ts`）已同步适配。

## 候选方案对比 → 选定方案

| 问题 | 方案 | 结论 |
|---|---|---|
| 事件循环阻塞 | A 改为同步 `def`（FastAPI 自动线程池）；B `run_in_threadpool` 包裹 | 选 B：保留 `async` 以便异步分块读上传，仅把计算段下放线程池 |
| 过期测试 | A 回退产品设计；B 按新设计更新断言 | 选 B：新默认值/模板为本批有意设计；随机预设用例改为显式传入 `carto_light_halo` 保证确定性；Canvas 桩补 `clip/fillRect/createLinearGradient` |
| `hashMode` | 修改 / 不动 | 不动（用户统计决策，已冲突注释需用户裁决） |

## 改动文件清单（本次审查新增，不含暂存区原有改动）

- `backend/api/crs.py`：`run_in_threadpool` 包裹 `resolve_crs_definition` 与 `reproject_geotiff_bytes`。
- `frontend/tests/portrayal/{corePresentation,servicePresentation,crossEngineAndAsyncEditor,olPresentation,symbolTemplates}.test.ts`：断言与 Canvas 桩对齐新符号设计。
- `Docs/Guide/frontend-structure.md`：登记 `AccordionCard.ts/.vue`、`blenderFrameCamera.ts`。
- `README.md`、`Docs/Guide/CHANGELOG.md`：升至 V3.7.42。

## 实测验证结果

见最终汇报；以最后一次编辑后的命令输出为准。

### Needs Real-Device / Manual Verification

- 真实 CGCS2000 / 西安 80 / UTM / 自定义 WKT 的 SHP/GeoJSON/GeoTIFF 样本在 OL 与 Cesium 的落位；
- 大体积（≥50 MB / ≥200 MB）文件遮罩确认的交互与取消；
- 属性表、TOC 样式页、手风琴卡片、地图下载面板在移动端（`pointer: coarse`）与深色主题下的视觉；
- 后端 `rasterio.warp` 对大范围旋转 GeoTIFF 的耗时与效果。

## 遗留与风险

- `analyticsHashMode.test.ts` 仍失败（HEAD 即如此，见上），需用户决定统计口径后统一代码、注释与测试。
- 测试日志中仍有 `Failed to resolve component: AccordionCard` 的 Vue 告警，来自测试内的最小化挂载环境（生产组件均已在 `components` 注册），不影响功能。
