# 2026-11-29 暂存区 Code Review 收口与 V3.7.17 版本归一

- **日期与时间**：2026-11-29 15:05 – 15:20（CST）
- **任务等级**：L2（跨模块 Code Review + Bug 修复 + 文档/版本归一）
- **本次版本**：V3.7.17（按用户当前会话明确指令，暂存区所有内部迭代号归一为此单一版本；依据 Force_command §0 优先级 1 临时豁免 §5「每任务 +1」）
- **任务来源**：用户指令：按 `Docs/Force_command.md` 审查暂存区代码；不执行任何 Git 写操作、不 stage；修复潜在 bug；更新文档与文件树；输出 V3.7.17 commit message。

## 问题分析（阶段一结论，先于修改落盘）

**核心症状**：
1. 暂存区 113 个文件（约 6,900 行新增）来自多次不规范迭代，README 当前版本误写为 V3.7.18，CHANGELOG 同时存在顶层 V3.7.18 和被声明为「批次唯一版本」的 V3.7.17，22 个版本锚点并存。
2. 四个分区的只读 Code Review 发现 5 类可复现缺陷：WMS 1.3.0 + EPSG:4326 的 `I/J` 换算用错轴范围；自定义 WMS 未标记 `wms/kind` 被误判为 ArcGIS，GetFeatureInfo 永远返回「未开放 Query」；`ol/layer/Group` 样式图层组在栅格换源时走 `setSource` 抛 `TypeError`；7 个 `hidden` 预设中 5 个 stack 指向已删除定义，旧 `l=` 链接落到空底图；窄屏 `min-width` 覆盖 `max-width` 且后续媒体查询把触屏命中区压回 36px。

**根本原因**：批量迭代各自独立验证，缺少跨模块统一审查；版本归并与代码修复分属不同会话，SSOT（README / CHANGELOG / 结构树）未做最终一致性核对。

**受影响模块**：`common/basemap`（定义/预设/URL 映射/WMS 点查）、`ol/basemap`（图层工厂）、`ol/layer`（面板样式）、`Docs/Guide`（版本与结构树）、`Docs/Architecture`（版本标记）。

**候选方案**：
- A. 仅改 README 版本号，保留 CHANGELOG 多版本条目 —— 版本冲突仍在，违反用户「统一版本」要求。
- B. 顶层保留一个 V3.7.17，子条目降格为追溯用 `#### 子项 V3.7.xx`，代码 bug 就地修复 —— 满足唯一版本锚点，历史可追溯，改动收敛。
- C. 删除所有历史版本号与过程日志 —— 破坏追溯链，违反 Force_command §6。

**选定方案**：B。版本与文档归一 + 代码缺陷最小修复 + 回归测试固化。

## 修改内容

1. **WMS GetFeatureInfo**：`getFeatureInfo.ts` 的 `I/J` 改为按实际发出的 `bbox` 第一/第二轴计算跨度；1.3.0 + EPSG:4326 的 I 随纬度、J 随经度，不再被钳制到地图角落。
2. **自定义 WMS 点查**：`arcgisRest.ts` 将「有 `infoFormat` 且未声明 `arcgis`」识别为 WMS，并补齐 `queryable` 默认值，`queryWmsFeatureInfo` 真正生效。
3. **样式图层组换源**：`basemapLayerFactory.ts` 禁止对 `LayerGroup` 走 `setSource` 轻量路径，强制重建图层并继承 styleGroup 元数据。
4. **停用预设 URL 回退**：新增 `HIDDEN_BASEMAP_URL_IDS`；`getBasemapIdByUrlLayerNumber` 与 `createBasemapUrlMappingFeature.getLayerIdByIndex` 对 hidden 编号返回 `null`，双引擎回退默认底图。
5. **移动端样式**：`min-width: min(180px, calc(100vw - 148px))`；窄屏 `.icon-toggle` 与触屏档统一为 40px / 20px glyph。
6. **测试**：`getFeatureInfo.test.ts` 增加 I/J 精确断言（500 / 400）；新增 `hiddenBasemapUrlFallback.test.ts` 覆盖 hidden 与正常编号。
7. **版本与文档归一**：README 三处 + 版本表（V3.7.17 / V3.7.16 / V3.7.15）；CHANGELOG 合并 V3.7.18 顶层条目与分享模式修复；架构文档 HEAD 标记统一 V3.7.17；`frontend-structure.md` / `project-structure.md` 计数与新文档登记。

## 修改原因

用户要求把暂存区多次不规范的 commit 信息整合为一个统一版本并修复潜在 bug。若只合并文案而不修复代码，URL 分享、WMS 点查与矢量样式链路仍会在真实交互中失败；若只修代码不归一份文档，版本 SSOT 继续冲突。

## 影响范围

- 前端：`common/basemap`、`ol/basemap`、`ol/layer`、Vitest 测试。
- 文档：README、CHANGELOG、Guide 结构树、Architecture 版本标记、过程日志。
- 不涉及后端、配置 key、部署面、Git 状态。

## 解决方案

```mermaid
flowchart TB
    subgraph Before["修复前（暂存区状态）"]
        A1["URL l=停用编号"] --> A2["hidden 预设仍被解析"] --> A3["stack 指向已删除定义 → 空底图"]
        B1["点击自定义 WMS"] --> B2["info 无 wms/kind"] --> B3["落入 ArcGIS identify → 无结果"]
        C1["mvt → 栅格换源"] --> C2["LayerGroup.setSource()"] --> C3["TypeError"]
        D1["README V3.7.18"] --> D2["CHANGELOG V3.7.18 + V3.7.17"] --> D3["版本 SSOT 冲突"]
    end
    subgraph After["修复后（V3.7.17 统一版本）"]
        E1["URL l=停用编号"] --> E2["hidden → null"] --> E3["回退默认底图"]
        F1["点击自定义 WMS"] --> F2["infoFormat → WMS 分支"] --> F3["GetFeatureInfo 正常返回"]
        G1["mvt → 栅格换源"] --> G2["强制重建图层"] --> G3["保留显隐/透明度/样式元数据"]
        H1["README / CHANGELOG / 架构 / 结构树"] --> H2["唯一版本 V3.7.17"] --> H3["历史编号仅作追溯子项"]
    end
    Before --> After
```

选型理由：所有修复均限制在既有函数契约内，不改变预设数组顺序（URL `l` 编号稳定），不新增配置 key，不触碰部署面，符合 Force_command §2 硬边界。

## 性能指标

未实测（本次为正确性与版本治理修复，无性能目标）。URL 同步节流沿用暂存区既有的 150ms 调度器，本次未改其参数。

## 测试方案

**Agent 已执行**：
- `npm test`（Vitest 5.1.2）：5 个测试文件 / 20 项全部通过。
- `npx vue-tsc --noEmit`：exit 0，0 错误。
- `python Scripts/CheckStructureTree.py`、`python Scripts/CheckConfigRegistry.py`：见交接块门禁结果。
- 平台红线自查（以搜索工具替代本环境缺失的 `rg`）：`backend/`、`deploy/`、`.github/` 零命中；前端仅命中既有 `maxRayDistance` 假阳性 35 处（体积云 raymarch 参数，Force_command §11.2 已登记）；生产基线三项（`ALLOW_PRIVATE_HOSTS=true` / `ALLOWED_HOSTS=*` / `RATE_LIMIT=0`）未命中。
- `git status --short` 多次只读核对：确认所有改动均为工作区/暂存区既有内容，未执行任何 Git 写操作。

**待用户实机验证**：
1. 在 2D/3D 各打开一处含 WMS GetFeatureInfo 的在线服务，点击要素，确认属性面板返回点击位置要素（重点验 1.3.0 + EPSG:4326）。
2. 打开历史分享链接 `?l=` 指向已停用编号（如原「标准电子」，编号以目录现值为准），确认自动回退默认底图而非空白。
3. 底图浮层在 320px 窄屏与触屏真机上确认不压盖鹰眼图、图标按钮命中区 ≥40px。
4. 由用户本人执行 commit（message 见会话交接块）；Agent 未 stage、未 commit。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/basemap/wms/getFeatureInfo.ts` | I/J 按 BBOX 实际轴范围换算 |
| `frontend/src/domains/common/basemap/wms/arcgisRest.ts` | 自定义 WMS 识别与 queryable 补齐 |
| `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts` | LayerGroup 换源强制重建 |
| `frontend/src/domains/common/basemap/basemapOptions.ts` | hidden 预设 ID 集合 + URL 解析回退 |
| `frontend/src/domains/common/url-state/useBasemapUrlMapping.ts` | 索引映射过滤 hidden 编号 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 窄屏 min-width 与触屏命中区 |
| `frontend/tests/ogc/getFeatureInfo.test.ts` | I/J 精确断言 |
| `frontend/tests/url-state/hiddenBasemapUrlFallback.test.ts` | 新增 hidden 编号回归测试 |
| `README.md` | 版本三处 + 版本表 + 测试说明 + 架构核对标记 |
| `Docs/Guide/CHANGELOG.md` | V3.7.17 单一版本条目 + 历史子项降格 |
| `Docs/Guide/frontend-structure.md` | 精选条目计数 + 测试目录说明 |
| `Docs/Guide/project-structure.md` | 新增多源样式方案文档登记 |
| `Docs/Architecture/agent-capability-system.md` | 现行版本与测试框架陈述纠正 |
| `Docs/LLM_record/26-11/2026-11-28/2026-11-28-architecture-docs-audit.md` | 版本与计数归一为 V3.7.17 |

## 遗留与风险

- 用户工作区存在两处**任务开始前即已有**的未暂存改动（`basemapPresets.ts`、`category-recommended.ts` 的 ESRI 地形底色调整），本次未触碰、未 stage，需用户自行决定归属。
- `hidden` 占位编号现在回退默认底图，旧分享链接不会显示原停用底图；这是刻意的安全降级，避免空白底图。
- 真机触屏与 WMS 点查需用户复验；F12 设备模拟不算通过。
- 原有 `frontend/tests/` 之外尚无更多单测覆盖，后续应逐步固化 Agent/路由断言。

## 交接块

- **本次版本**：V3.7.17（2026-11-29）
- **任务等级**：L2
- **一句话结论**：暂存区批次归并为唯一版本 V3.7.17，修复 5 类 Code Review 缺陷并同步版本/结构树文档。
- **日志路径**：`Docs/LLM_record/26-11/2026-11-29/2026-11-29-staged-code-review-v3.7.17.md`
- **门禁结果**：CheckStructureTree ✅（771/771）/ CheckConfigRegistry ✅（七项全过）/ CheckDomainDeps ✅（0 跨域）/ CheckVueParadigm ✅（73 组件）/ basemap-catalog ✅（221 预设）/ layer-definitions ✅（235 定义）/ Vitest ✅（20/20）/ vue-tsc ✅（0 错误）/ ESLint ✅ / 平台红线 ✅（仅既有假阳性）
- **待用户操作**：实机复验 WMS 点查、停用编号回退、窄屏命中区；由用户本人执行 Git 提交。
- **遗留与风险**：见上节；未执行任何 Git 写操作。
