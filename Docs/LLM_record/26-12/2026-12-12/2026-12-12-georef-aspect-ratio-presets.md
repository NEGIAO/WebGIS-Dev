# 2026-12-12 坐标往返框选宽高比预设与提示词动态注入（V3.7.31 / L2）

## 日期与时间

2026-12-12 20:05

## 任务等级

L2（跨组件契约扩展 `ExtentPicker` → `GeorefStudio` + 纯函数工具与单元测试 + i18n 双语 + 文档与版本同步）

## 版本

**V3.7.31**（在当前未提交工作区 V3.7.30 基础上递进）

## 问题分析

1. **直接症状**：用户在「影像坐标往返（`GeorefStudio`）」第 1 步自由拖拽地图框选导出范围时，常生成非标准比例影像（如 `1781×2048`），上传给常见多模态生图/图像编辑模型后，模型往往将其强制输出为 `1:1`、`9:16`、`3:4`、`4:3`、`16:9` 等标准比例，导致回注重建 GeoTIFF 时触发长宽比不一致告警，像素与真实地理坐标无法无损恢复（出现拉伸或裁切错位）。
2. **根本原因**：
   - `ExtentPicker` 仅支持任意宽高比的自由矩形框选与直接取全视口，缺少可控的 `aspectRatio` 约束能力。
   - `GeorefStudio` 第 2 步提示词虽然要求「保持长宽比不变」，但未显式注入当前选定的精确目标比例（如 `16:9`），也未在自由模式与锁定模式下差异化强化约束文案。
3. **几何一致性验证**：`backend/domains/tiles/georef/georef_engine.py` 的 `plan_export` 将 `EPSG:4326` 的 `bbox` 转换到 `EPSG:3857` 后按 `width_m / height_m` 计算输出像素尺寸 `out_w × out_h`；而 OpenLayers 二维视图同样以 `EPSG:3857` 为工作坐标系。因此在 `EPSG:3857` 中按标准比约束框选边界，经过 `toLonLat` → `4326` → `3857` 往返转换后，后端导出的像素宽高比与预设标准比例严格一致，且在 `1024 / 1536 / 2048` 三个长边档位下均为精确整数尺寸（如 `16:9` → `1024×576` / `1536×864` / `2048×1152`）。

## 修改内容

1. **新增纯函数工具 `frontend/src/domains/common/data-import/utils/georefAspectRatio.ts`**：
   - 定义 5 种标准多模态生图比例预设（`1:1`、`9:16`、`3:4`、`4:3`、`16:9`）与 `free`（自由比例）兜底类型。
   - 实现 `computeAnchoredAspectExtent`（拖拽四象限锁定比例与 `EPSG:3857` 世界边界等比缩放钳位）、`fitCenteredAspectExtent`（支持「视口内接」与「切换比例保面积」两种重算模式）、`computeExpectedOutputSize` 与 `formatActualAspectRatio`。
2. **扩展通用框选组件 `ExtentPicker`（`ExtentPicker.ts` / `ExtentPicker.vue`）**：
   - 新增向后兼容的可选 prop `aspectRatio: number | null`（默认 `null`，不影响 `BuildingFetchPanel`、`MapDownloader`、`SpatialAnalysisPanel` 原有自由框选行为）。
   - 锁定比例时通过隐藏内置自由 `.ol-dragbox` DOM 框、在 `VectorLayer` 实时渲染受约束 `Polygon.fromExtent` 的方式，实现拖拽四象限丝滑锁定比例预览与最终落框；点击「当前视图」时按 `inscribe`（`scale = 0.92`）从当前视口中心生成最大内接标准框并显示蓝色高亮；已有选区时切换 `aspectRatio` 会按 `preserve-area` 自动重算选区并重新派发 `extent-change`。
3. **升级 `GeorefStudio` 面板与双语 i18n（`GeorefStudio.ts` / `GeorefStudio.vue` / `zh-CN/misc.ts` / `en-US/misc.ts`）**：
   - 第 1 步导出范围上方新增 6 项宽高比预设切换按钮组（默认选中 `1:1`），显示各档位目标比例与预计输出像素尺寸；选 `free` 时给出易变形风险提醒。
   - 第 2 步 `promptText` 动态注入 `{ratio}`（当前比例标签，或自由比例实测比）与 `{ratioRule}`（锁定比例强调严格遵循标准画幅与像素尺寸；自由比例提醒不得强行规整为 `1:1` / `16:9` 等预设画幅）。
4. **单元测试与仓库文档同步**：
   - 新增 `frontend/tests/georef/georefAspectRatio.test.ts`。
   - 同步 `Docs/Guide/frontend-structure.md`、`README.md` 与 `Docs/Guide/CHANGELOG.md` 至 **V3.7.31**。

## 修改原因

从前端源头锁定与主流多模态生图 API 对齐的标准画幅比例，并把明确的比例和像素规格写入 AI 提示词，消除模型隐式重采样或裁切填充导致的地理坐标还原失真；同时保留 `free` 选项与现有其他面板的 `ExtentPicker` 自由框选行为，避免破坏性变更。

## 影响范围

- `frontend/src/domains/common/data-import/utils/georefAspectRatio.ts`（新增）
- `frontend/src/domains/common/components/ExtentPicker.ts`、`ExtentPicker.vue`
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`、`GeorefStudio.vue`
- `frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`
- `frontend/tests/georef/georefAspectRatio.test.ts`（新增）
- `Docs/Guide/frontend-structure.md`、`README.md`、`Docs/Guide/CHANGELOG.md`、本过程日志

## 解决方案

```mermaid
flowchart TD
    A[GeorefStudio 宽高比预设<br/>1:1 默认 / 9:16 / 3:4 / 4:3 / 16:9 / free] --> B{georefAspectRatio.ts<br/>纯函数计算}
    B -->|锁定比例 ratio != null| C[ExtentPicker EPSG:3857 锁定框选]
    C -->|拖拽框选| C1[computeAnchoredAspectExtent<br/>四象限等比 + 边界等比钳位]
    C -->|当前视图| C2[fitCenteredAspectExtent inscribe<br/>视口中心内接 92%]
    C -->|切换预设比例| C3[fitCenteredAspectExtent preserve-area<br/>原地保面积重算并高亮]
    C1 & C2 & C3 --> D[toLonLat EPSG:4326 bbox]
    D --> E[后端 plan_export<br/>3857 精确整像素 out_w × out_h]
    A & E --> F[GeorefStudio promptText<br/>动态注入 ratio 与 ratioRule]
```

## 性能指标

不涉及大数据量渲染与长耗时计算；`DragBox` 拖拽过程仅更新单要素 `VectorSource` 几何，时间复杂度 `O(1)`。

## 测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `cd frontend; npx vue-tsc --noEmit` | exit 0，无输出 |
| ESLint（8 个变更/新增前端文件） | `cd frontend; npx eslint src/domains/common/data-import/utils/georefAspectRatio.ts src/domains/common/components/ExtentPicker.ts src/domains/common/components/ExtentPicker.vue src/domains/common/data-import/components/GeorefStudio.ts src/domains/common/data-import/components/GeorefStudio.vue src/locales/zh-CN/misc.ts src/locales/en-US/misc.ts tests/georef/georefAspectRatio.test.ts` | exit 0 |
| 前端单测全量 | `cd frontend; npx vitest run` | **18 files / 156 tests passed**（含新增 `tests/georef/georefAspectRatio.test.ts` 8 tests） |
| 生产构建 | `cd frontend; npm run build` | exit 0（4842 modules，built in 11.44s） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | **通过**：文档条目 815 · 磁盘文件 815 · 漏登记 0 · 幽灵条目 0（同步补录了工作区既有未登记文件 `resolveOlViewForConversion.ts`） |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | **通过**：B1–B4 / F1–F3 全通过（catalog 170 key · 前端 VITE_ 13 个） |
| 域依赖门禁 | `python Scripts/CheckDomainDeps.py frontend/src` | **通过**：`TOTAL: 0` |
| Vue 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | **通过**：范式化组件 80 个全部通过 |
| UI 约定门禁 | `python Scripts/CheckUiConventions.py` | **通过**：z-index `0/82`、原生 select `0/0`、内联 svg `58/61`、硬编码十六进制色值 `841/975` |
| 版本一致性门禁 | `python Scripts/CheckVersionConsistency.py` | **通过**：`OK V3.7.31 · README 三处 + CHANGELOG 一致，版本表 3 行` |

### 待用户实机验证

1. 打开「坐标往返（GeorefStudio）」面板，确认第 1 步默认选中 `1:1` 宽高比，并在底图上拖拽框选：确认红色预览框与蓝色落框始终严格保持 `1:1`，预计输出尺寸与所选画质档位一致（如 `1024×1024` / `1536×1536` / `2048×2048`）。
2. 先框选后分别切换 `9:16`、`3:4`、`4:3`、`16:9`，确认地图蓝色选区原地自动按新比例重算、预计输出尺寸对应变为精确整数（如 `576×1024` / `768×1024` / `1024×768` / `1024×576`），且第 2 步提示词同步更新对应比例与像素约束。
3. 切换为「自由比例」，确认出现畸变提醒提示词且恢复自由拖拽框选；检查「下载地图 / 建筑提取 / 空间分析」面板的 `ExtentPicker` 仍可自由框选无异常。
4. 点击「当前视图」，确认锁定比例时生成居中的标准比例选区；使用手机触屏仿真检查宽高比按钮可点击高度（`>=44px`）。

## 变更文件清单

> 说明：本会话**未执行任何 Git 写操作**（未执行 `git add` / `commit` / `push` 等）。

| 路径 | 变更类型 | 说明 |
|---|---|---|
| `frontend/src/domains/common/data-import/utils/georefAspectRatio.ts` | 新增 | 标准宽高比预设、四象限锁定框选、`inscribe`/`preserve-area` 重算、输出尺寸与比例格式化纯函数 |
| `frontend/src/domains/common/components/ExtentPicker.ts` | 修改 | 新增可选 `aspectRatio` prop、锁定比例拖拽与「当前视图」居中内接、切换比例原地重算 |
| `frontend/src/domains/common/components/ExtentPicker.vue` | 修改 | 锁定比例时隐藏 OL 原生自由 DOM 框 `.extent-picker-dragbox-hidden` |
| `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | 修改 | 接入 `aspectRatioId`（默认 `'1:1'`）、`expectedSize`、`aspectRatioHint` 与动态注入 `{ratio}` / `{ratioRule}` 的 `promptText` |
| `frontend/src/domains/common/data-import/components/GeorefStudio.vue` | 修改 | 新增 6 项宽高比单选按钮组（全部走主题 CSS 变量、触屏档 `44px`），并透传 `:aspect-ratio` 至 `ExtentPicker` |
| `frontend/src/locales/zh-CN/misc.ts` | 修改 | 新增 `georef` 宽高比与提示词比例规则中文字段 |
| `frontend/src/locales/en-US/misc.ts` | 修改 | 新增 `georef` 宽高比与提示词比例规则英文字段 |
| `frontend/tests/georef/georefAspectRatio.test.ts` | 新增 | 8 项单元测试覆盖 5 种比例四象限拖拽、边界钳位、内接/保面积重算、三档整数尺寸 |
| `Docs/Guide/frontend-structure.md` | 修改 | 补录 `georefAspectRatio.ts` 与既有工作区 `resolveOlViewForConversion.ts` |
| `README.md` | 修改 | 同步版本至 `V3.7.31`（三处 + 最近 3 条版本表） |
| `Docs/Guide/CHANGELOG.md` | 修改 | 新增 `V3.7.31` 变更条目 |
| `Docs/LLM_record/26-12/2026-12-12/2026-12-12-georef-aspect-ratio-presets.md` | 新增 | 本会话维护过程日志 |

## 遗留与风险

1. 本功能解决的是输入画幅与标准多模态 AI 输出画幅一致时的失真问题；若用户仍选用 `free` 自由比例，或目标 AI 工具强制只输出单一固定比例（如某些平台仅支持 `1:1`）而用户导出了 `16:9` 影像，仍可能触发比例变化，需要用户按面板提示匹配或回退。
2. 全仓 6 项脚本门禁、`vue-tsc`、ESLint、Vitest 156 例单测与 `npm run build` 已全部通过；交互框选视觉与端到端导出/生图/回注链路需待用户实机按上述验证清单确认。

## 平台红线自查（§11.2）

- 红线 1–8 扫描（变更目录范围）：仅命中 `BuildingFetchPanel.vue:309` 既有文案键 `complianceRuleNoBypass`，实际红线代码 **0 命中** → **通过**。
- 红线 9 扫描（`deploy/.env`）：输出 `REDLINE-9-CLEAN` → **通过**。
- 本批未引入任何代理 / 隧道 / 浏览器自动化 / 验证码对抗 / 反向 SSH / 运行时下载执行 / Agent 系统权限 / 防休眠逻辑。
