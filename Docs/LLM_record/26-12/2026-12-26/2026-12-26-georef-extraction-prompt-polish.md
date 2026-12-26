# AI 提取类提示词工程润色与 Chroma-Key 原位平涂规范

> **日期**：2026-12-26  
> **状态**：已完成（已通过全量自动化门禁、单测与构建）  
> **关联范围**：`frontend/src/domains/common/data-import/utils/georefPromptPresets.ts`、`georefPromptBuilder.ts`、`georefVectorizeUtils.ts`、`composables/useGeorefVectorize.ts`、`components/GeorefStudio.{ts,vue}`、`locales/{zh-CN,en-US}/misc.ts`

## 1. 工程权衡分析（为什么弃用 `alpha = 0` 与黑白二值图）

| 方案 | 优势 | 核心缺陷 | 结论 |
| --- | --- | --- | --- |
| 透明底（`alpha = 0`） | 直观、可直接走 Alpha 提取 | 1) Gemini/豆包/混元等多数生图模型原生不支持真透明通道，易把棋盘格灰白格子直接画进像素；2) 擦除背景等同于丢弃模型自回归/扩散过程中的**空间锚点**，道路/建筑边缘极易飘移与漏绘 | 不作默认提示词 |
| 纯黑白二值图（0/255） | 理论阈值简单 | 1) 强触发模型训练分布中的「简笔画/线稿/平面图」先验，导致过度简化、抹平细小支路与复杂屋顶转角；2) 完全丢弃原图纹理锚点，发生明显几何位移与比例失真 | 弃用 |
| **原位高反差 Chroma-Key 纯平涂覆盖（本方案）** | 1) 完整保留原图作密集空间锚点，几何贴合度显著更高；2) 不依赖模型 Alpha 通道支持，全平台通用；3) 高饱和霓虹色与自然地物 RGB 欧氏距离极大，配合后端 `rgb_direct`（`color_tolerance=32`，跳过 5×5 开运算）即可精准直提并保细路锐角 | 若目标色与自然地物接近易混入背景（通过选用高反差荧光色规避） | **采用为默认策略** |

## 2. 消除基础提示词自相矛盾

旧版 `georef.prompt` 存在 2 处硬冲突，会直接拉低前沿多模态模型的指令遵循率：
- 原第 4 条固定要求「保持原图光照方向与阴影关系」——与纯平涂覆盖、全幅 6 类地物分割和 Blender 脚本任务直接冲突；
- 原第 5 条固定要求「其余像素尽量保持原样」——与 `landCoverClassify`（100% 覆盖像素）、`styleTransfer`、`model3dBlender` 冲突。

**整改**：引入 5 类模式专属规则 `promptModeRule.{preserve,overlay,segment,stylize,model3d}`，由 `georefPromptPresets.ts` 声明每项预设的 `category` 与 `modeRuleKey`，经 `georefPromptBuilder.ts` 动态注入第 4 条 `{modeRule}`；并将基础提示词收敛为 5 条零冲突硬约束。

## 3. 单类提取高反差 Chroma-Key 色表（单一事实来源）

统一以 RGB 元组定义并经 `rgbTupleToHex` 派生 hex（零源码硬编码 `#rrggbb`）：
- `roadExtract`（道路交通）：荧光品红 `RGB(255, 0, 255)` / `#ff00ff`（自然遥感影像极少出现高纯品红，不加黑边以防吞没细窄乡道）
- `buildingExtract`（建设用地）：高亮玫红 `RGB(255, 0, 128)` / `#ff0080`（严禁画阴影与立面拉伸，相邻建筑用 `RGB(0, 0, 0)` 细黑轮廓分隔防粘连）
- `waterExtract`（水体）：纯亮青 `RGB(0, 255, 255)` / `#00ffff`（与深蓝/墨绿真水体及建筑/山体阴影拉开充足 RGB 距离，保留江中岛与跨河桥梁）
- `vegetationExtract`（植被绿地）：荧光翠绿 `RGB(0, 255, 64)` / `#00ff40`（高明度纯荧光绿与自然深绿/暗绿树荫区分明显，配合 `color_tolerance=32`）

各色两两欧氏距离均 ≥ 127，远高于 `color_tolerance=32`，且与第 4 步「指定 RGB 直提」自动同步。

## 4. 验收标准

- 双语提示词（`zh-CN`/`en-US`）完整消除 `alpha = 0`、光照/阴影及「其余保持原样」自相矛盾，所有占位符正确插值。
- Step 2 选中 4 类单类提取预设时直观展示目标高反差纯平涂色条，并自动同步 Step 4 为 `rgb_direct`、预填对应单类 RGB 规则、`colorTolerance=32`、`morphClean=false`、`simplifyPx=0.8`。
- `georefPromptPresets.test.ts` 与 `georefVectorizeWorkflow.test.ts` 新增回归用例全绿。
- 全部 9 项仓库门禁（`CheckUiConventions` 保持 `172/172`、`CheckArchGuardrails` `TS>700=23/23`、`CheckBundleBudget` 全过）及前端 `typecheck` / `eslint` / `vitest` / `build` 全部退出码 0。

## 5. 验证结果

### Automated Verified（全部退出码 0）

- 仓库一致性门禁（9/9 通过）：
  - `python Scripts/CheckStructureTree.py --quiet`：PASS（文档条目 `1043` / 磁盘 `1043`，漏登记 `0` / 幽灵 `0` / 漂移 `0`）
  - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端文档 `201` / 磁盘 `201`，TODO `46` / 漏索引 `0`）
  - `python Scripts/CheckConfigRegistry.py -q`：PASS
  - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（`90` 个组件全部通过）
  - `python Scripts/CheckUiConventions.py`：PASS（`z-index: 0`, 原生 `<select>: 0`, 内联 `<svg>: 12/12`, 硬编码十六进制色值 `172/172`）
  - `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.53`）
  - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
  - `python Scripts/CheckBundleBudget.py`：PASS（`cesium_container_gzip_kb 186.00 <= 186.03 (-0.03)`、`entry_closure_gzip_kb 85.26 <= 85.27 (-0.01)`、`entry_js_gzip_kb 23.78 = 23.78`、`home_view_gzip_kb 205.31 <= 205.34 (-0.02 -> -0.03)`、`landing_view_gzip_kb 13.77 = 13.77`）
- 前端：
  - `npm run typecheck`：PASS（0）
  - `npx eslint src --max-warnings=0`：PASS（0）
  - `npx vitest run`：PASS（`179` 个测试文件，`1217` 个测试全部通过，耗时 `14.57s`；含 `georefPromptPresets.test.ts` 与 `georefVectorizeWorkflow.test.ts` 新增回归）
  - `npm run build`：PASS（`built in 14.63s`）

### Needs Real-Device / Manual Verification

- 使用 GPT-image、Gemini Nano Banana、通义/豆包/混元等实际模型对比新旧提取提示词（道路/建筑/水体/植被/耕地/地类分类）：核验是否彻底消除棋盘格伪透明、几何漂移与阴影误提取，以及第 4 步 `rgb_direct`（`color_tolerance=32`）直接提取后的几何贴合精度。
- 真实浏览器走查第 2 步单类提取预览色条及点击预设后第 4 步自动切换为「指定 RGB 直提」的 UI 表现。
