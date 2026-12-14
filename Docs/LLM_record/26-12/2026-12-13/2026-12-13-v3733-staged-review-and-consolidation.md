# V3.7.33 暂存区审查、缺陷修复与版本整合

- 日期与时间：2026-12-13 20:06（Asia/Shanghai；分析先于代码修复）
- 任务等级：L2；审查已有实现并修复缺陷，不新增架构、依赖或配置。
- 正式版本：依用户当前指令统一为 V3.7.33，优先于 Force_command §5 的逐任务递增。保留四份过程日志，不修改 Git 索引和历史。

## 问题分析

核心症状：144 个暂存文件已实现统一表达、模板、TOC 编辑和 KML/KMZ 交换，但首轮 360 个测试未覆盖圆角底板、派生对象与数据重绑定等路径；自动测试通过不足以证明这些交互正确。

根本原因与受影响模块：

1. OL 普通文字与 Icon 位移的 Y 轴方向不同，圆角底板直接复用 offsetY 导致位置反转。
2. Cesium 导出/属性表把符号编译生成的描边、外衬、底板当成业务实体；绘制标签筛选又按主实体身份筛掉底板的布局元数据。
3. Cesium 表达桥只检查图层 ID，重新声明 CRS 后同 ID 的 EntityCollection 已替换，编译器仍绑定旧集合。
4. 矩形缺少标签锚点；圆角多边形标签没有沿用普通标签的地形高度参考。
5. KML 颜色转换与协议接受范围不一致：transparent 先被转成黑色，短 alpha/HSL/现代 rgb 写法不能正确交换。
6. TOC 规则读回与重建可能把数值条件变成字符串，或在修改颜色时丢失原过滤表达式；导出坐标当前恒写高度 0，造成三维几何数据损失。实施前继续以实际代码和回归用例确认。
7. OL 高级箭头提交为 replace，但专用箭头几何/渐变仅在 merge 时保留，提交后退化为普通线；显式点样式遗漏半径，箭头专用面板参数也没有计入显式意图。修复须保留专用渲染并让面板参数进入文档。
8. 高级绘制选中后修改参数只写旧 styleConfig，不更新权威 presentation，取消高亮后修改消失；需更新同一个表达文档而不是另保留一套显示状态。
9. KMZ 图标读取失败被捕获并跳过，但仍按预期图标数提示完整成功，压缩包留下悬空 href；改为明确拒绝本次导出。
10. KMZ 自动生成 PNG 已烘焙颜色和 alpha，KML IconStyle 再次调制导致变暗/变透明；生成图标改用白色不透明调制，自定义原始图标保持原调色语义。
11. 独立注记复用图层标签配置时遗留 expression，解析优先级高于新输入 text，导致注记显示错误；独立注记固定文字时须清掉表达式。
12. 标注远近距离允许相等，或图层/要素稀疏覆盖合成后倒置；Cesium 底层 Label/Billboard 要求 far > near，否则在场景更新期间抛错。协议校验显式范围，编译器须在创建图元前校验最终范围，使事务能拒绝并恢复。
13. 外部并行修补把已归一化的非空默认参数对象当作“用户已编辑”，导致基础/高级绘制仍永远不随机；显式样式路径 autoLabel=false 又使后续 TOC 开标注失效。按 touched 标志与值差异判定意图，标签通道始终可用，初始显隐交给表达文档控制。

## 修改原因

用户需要把本批暂存内容作为一个可审查、可人工测试的正式版本。修复仅限本批表达和交换链路，保留工作区变更供用户自行查看和暂存。

## 解决方案

候选方案：扩大重构为新接口，或在现有端口/编译器/导出漏斗补齐身份、坐标和数据类型契约。选择后者，避免改变已实现架构，使用行为回归用例证明修复。

实施顺序：记录分析 → 各引擎和公共链路最小修复 → 统一发布入口与指南 → 同步文件树 → 自动门禁和构建 → 交付人工测试与 commit message。

```mermaid
flowchart LR
    A[TOC 表单与 AI 命令] --> B[common portrayal 文档与事务]
    B --> C[OL 编译器：统一文字偏移]
    B --> D[Cesium 桥：跟随实际实体集合]
    D --> E[业务实体与派生符号分离]
    E --> F[属性表与导出：仅业务几何]
    B --> G[KML 交换：颜色和规则类型]
    G --> H[KML/KMZ：几何与样式往返]
```

图示为现有模块关系及本次修复落点，交付用户审阅；不表示实机视觉验收已完成。

## 修改内容

**代码缺陷修复（#1–#10 已含于暂存区，#11 在工作区，均附回归用例）**：

1. OL 文字偏移统一：原生 `Text` 用 `offsetY`、圆角胶囊 `Icon` 用 `displacement:[offsetX,-offsetY]`，二者屏幕位移一致（`olPresentation.test.ts` 位移断言）。
2. Cesium 业务/派生实体分离：`cesiumBusinessEntities` 过滤符号编译派生的描边/外衬/底板，属性表、计数、GeoJSON/KML 导出仅取业务几何；绘制标签筛选保留底板布局元数据。
3. 表达桥重绑定：`cesiumPresentationBridge.sync` 检测同 ID 的 `EntityCollection` 替换，解绑旧集合并重编译到新集合（`cesiumPresentation` 重绑定用例）。
4. 矩形标签锚点与圆角多边形地形高度：`entityLabelAnchor` 补矩形顶面锚点，标签沿用普通标签的地形高度参考。
5. KML 颜色往返：`parseCssColor`/`cssColorToKml` 保留颜色自身 alpha，transparent/短 alpha/HSL/现代 rgb 记法正确交换（`kmlStyledExport.test.ts` 颜色用例）。
6. TOC 规则类型与表达式保留：数值条件读回保持 number，改色保留原过滤 AST 与分支标签/默认符号；导出坐标按几何维度写高程（`crossEngineAndAsyncEditor.test.ts` 规则用例、`kmlStyledExport.test.ts` XYZ 用例）。
7. OL 箭头 replace 保留专用几何/渐变：`buildGeometryStyle` 对箭头工具从现坐标重建头部/渐宽轮廓，replace 仅替换外观；面板专用参数计入显式意图（`olPresentation.test.ts` 箭头用例）。
8. 高级绘制 presentation 同步：选中后改参数更新权威 presentation 而非仅旧 styleConfig，取消高亮后修改保留（`olPresentation.test.ts` 单要素编辑用例）。
9. KMZ 图标失败拒绝导出：`fetchIconBlob` 失败 throw → 整次导出 reject，不再误报成功（`kmlStyledExport.test.ts` 图标失败用例）。
10. 烘焙图标白色调制：自动生成 PNG 已烘焙颜色/alpha，IconStyle 用 `FFFFFFFF` 白色调制避免二次变暗；自定义原始图标保持原调色（`kmlStyledExport.test.ts` 烘焙用例）。
11. 独立注记清表达式：`createPresentationAnnotation` 置 `label.expression=null`，固定文字优先于继承表达式。

**文档与版本整合（本次收尾，工作区未暂存）**：

- 根 README 三处版本号统一为 V3.7.33；版本演进表归并为 V3.7.33 / V3.7.32 / V3.7.31 三行。
- CHANGELOG 删除 V3.7.34 / V3.7.35 独立条目，合并为唯一 V3.7.33 整合条目（吸收 TOC 枚举、空边框色校验、注记表达式修复）。
- 补全本整合日志的修改内容 / 变更文件清单 / 测试方案。

## 影响范围

前端统一表达核心、OL/Cesium 符号编译与生命周期、TOC 编辑、属性表及 KML/KMZ 导出导入；发布索引、架构/API 指南和目录树。

## 性能指标

本次为正确性修复，未实测 GPU、帧率与触屏性能，不宣称性能提升。

## 测试方案

| Agent 已执行 | 待用户实机验证 |
|---|---|
| 全量 Vitest：43 文件、392 用例通过（含 #1–#11 回归）；`vue-tsc --noEmit` 0 错误；门禁全绿——CheckStructureTree（864 条目零漂移）、CheckConfigRegistry（172 key）、CheckVersionConsistency（V3.7.33 三处 + CHANGELOG 一致、版本表 3 行）、CheckDomainDeps（0 跨域违规）、CheckVueParadigm（85 组件）、CheckDocumentation（后端树 119/119、TODO 索引 40）、CheckUiConventions（基线持平） | 点线面模板、普通/圆角标签位移、多选/规则编辑、三维重声明 CRS、派生对象清理、KML/KMZ 第三方软件往返、独立注记固定文字、WebGL/GPU 与 iOS/Android 真机触屏交互 |

## 变更文件清单

本次整合收尾改动（工作区，未暂存，供用户审查）：

- `README.md` — 三处版本号统一 V3.7.33，版本演进表归并三行。
- `Docs/Guide/CHANGELOG.md` — 合并 V3.7.34 / V3.7.35 为唯一 V3.7.33 整合条目。
- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-v3733-staged-review-and-consolidation.md` — 补全修改内容 / 清单 / 测试方案。

原暂存批次 158 个文件（统一表达核心、OL/Cesium 编译、TOC 编辑、KML/KMZ 交换、模板库、测试与文档）的完整路径由本批过程日志与 `Docs/Guide/project-structure.md`、`Docs/Guide/frontend-structure.md` 追溯；代码缺陷修复 #1–#10 已含于暂存区，#11 在工作区。

## 遗留与风险

- 自动测试不能替代 WebGL/GPU、第三方 KML 软件和 iOS/Android 真机验证。
- 本次 Agent/子任务没有执行 Git 写操作。20:06 索引 SHA256 为 `993DB7E6B8FFCE4150D934A480D997B281EEC39B1C4482F02911C7119D4C0C27`，随后外部并行会话修改并暂存，复核为 `292E39AED64EBCA3018A3A53BEF4D61802EEE32D5115CA794AD2E8FE7CD05F4C`，暂存文件数 144 → 152；因此不能声称索引整场未变。已告知用户，保留并重新读取外部改动。
- Mermaid 图交付审阅，实机与图示审阅结论尚未取得。
