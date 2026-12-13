# 文档账、TODO 生命周期与过时指引对账清理（V3.7.33）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 13:00
- **任务等级**：L2（常规 · 全库文档核验、TODO 归档、幽灵待办销项与过时指引修正；用户已授权顺序执行前三批清理）
- **本次版本**：V3.7.32 → **V3.7.33**（`V3.7.32` 已被并行 `georef-prompt-presets` 任务占用，按 `Force_command.md` §5 顺延）

---

## 一、问题分析

1. **核心症状**：
   - `Docs/TODO/bugfix-optimization-plan.md` 仍将 **P3-6（JS→TS 迁移）**、**P3-9（`tsconfig strict:true`）**、**后端结构树无门禁**、**`en-US` 缺 204 个 i18n 键**、**`WebGLTile.js` 无效动态导入** 以及 **已删除死文件（`compass-metadata/`、`public/cesium/index.js`/`index.cjs`）** 记为未完成或待删。
   - `Docs/TODO/` 根层存在 10 份已完成实施或已被取代/失效的方案文件，未按 `Docs/TODO/README.md` §5 规则迁入 `archive/`；`Docs/Guide/project-structure.md` 中 `backend-reorg-plan.md` 存在重复条目。
   - 外围文档与源码注释存在历史滞后：`Docs/Guide/dev-guide.md` 仍以已重构的 `components/` + `.js` + `api/backend.js` 为示例；`Docs/Refactor.md` 仍标「草案 / 待确认」；`Docs/README_EN.md` 停在 `V3.7.29` 且存在中英混写；`frontend/index.html` 注释版本停在 `V3.7.17`；`viewScale/*.ts` 等源码注释仍引用旧路径 `Docs/TODO/ol2cesium.md` 或未归档前的 `Docs/TODO/*.md`。
2. **根本原因**：早期高速迭代后代码已全面 TS 化、门禁已补全、方案已实施，但部分滚动规划条目、外围说明文档和注释路径未随代码一并核验销项。
3. **受影响模块**：`Docs/TODO/` 及其索引与 `archive/`、`Docs/Guide/dev-guide.md`、`Docs/Guide/project-structure.md`、`Docs/Refactor.md`、`Docs/README_EN.md`、`frontend/index.html` 注释、`frontend/src/` 少量注释引用、根 `README.md` 与 `Docs/Guide/CHANGELOG.md`。

---

## 二、修改内容

1. **销项 `Docs/TODO/bugfix-optimization-plan.md` 6 处幽灵账与 P3-3**：
   - 核实并关闭 P3-6（`frontend/src` 实测 `0 .js / 777 .ts / 82 .vue`）、P3-9（`strict: true` 与 `noImplicitAny: true` 已启用）、L458（`Scripts/CheckDocumentation.py` 已覆盖后端 118 文件双向核对并接入 PR CI）、L296（`zh-CN` 与 `en-US` 21 模块键值 0 缺失）、L421（`WebGLTile.js` 已全走动态 `import()`）、L171/L251（`compass-metadata/` 与 `public/cesium/index.{js,cjs}` 已从磁盘删除），并同步更新 P3-3（`src/composables` 已清零、`utils/` 已分域至 `domains/common/utils` 与 `domains/ol/utils`）。
2. **归档 10 份 `Docs/TODO/` 已完成/失效方案并同步索引**：
   - 7 份有外部引用的已完成/搁置方案迁入 `Docs/TODO/archive/`，原路径保留转向页以保持历史链接有效：`2026-11-27-basemap-catalog-requirements.md`、`2026-11-28-ogc-map-services-complete-plan.md`、`2026-12-01-layer-geometry-metrics-plan.md`、`2026-12-08-sidepanel-ui-alignment-plan.md`、`2026-12-11-download-backend-restore-enhance-plan.md`、`2026-12-11-geotiff-ai-roundtrip-plan.md`、`plan-download-feature-git-marker.md`（外部待验收边界仍在 `TODO/README.md` 与 `bugfix-optimization-plan.md` 保留追踪）。
   - 3 份无外部引用且已完成/被取代/失效的方案直接迁入 `Docs/TODO/archive/`：`2026-11-28-remove-legacy-basemap-category-group-plan.md`、`2026-11-28-ogc-standard-map-services-alignment-plan.md`、`proxy-ssrf-hardening-plan.md`。
   - 同步更新 `Docs/TODO/README.md` 二/三节索引表与 `Docs/Guide/project-structure.md`（并消除 `backend-reorg-plan.md` 重复条目）。
3. **修复过时引导文档与源码注释引用**：
   - 重写 `Docs/Guide/dev-guide.md` 示例为现行 `domains/` + `.ts` + `api/backend/<domain>.ts` + `Force_command.md` 流程。
   - 在 `Docs/Refactor.md` 文首补「历史架构草案已落地」说明与现行导航链接（保留原文作历史记录）。
   - 同步 `Docs/README_EN.md` 至 `V3.7.32`、修正 L47 中英混写与版本表；更新 `frontend/index.html` 头部注释日期与版本号。
   - 修正 `viewScaleConverter.ts`、`viewScale/*.ts`（`ol2cesium.md` → `Docs/Architecture/ol-cesium-coordinate-transform-spec.md`）及 `agentCapabilityRegistry.ts`、`unifiedActionRouter.ts`、`useCesiumDrawMeasure.ts`、`useCesiumRouteRendering.ts`、`useCesiumRenderMode.ts` 注释中的旧 `Docs/TODO/` 路径。

---

## 三、修改原因与影响范围

- **原因**：消除「文档声称待做、代码早已完成」的信息噪声，确保后续会话和开发者基于真实基线决策，避免重复返工或按过时规范施工。
- **影响范围**：仅文档、规划索引、HTML 头部注释与 TS 文件注释；零运行时逻辑与 API 契约变更。

---

## 四、解决方案

```mermaid
flowchart LR
    CODE["代码与门禁实测真值"] --> AUDIT["逐项核验"]
    AUDIT --> BFO["bugfix-optimization-plan.md 销项 6 类幽灵账"]
    AUDIT --> TODO["Docs/TODO 10 份迁入 archive/ (7 留转向页 + 3 直迁)"]
    TODO --> INDEX["TODO/README.md + project-structure.md 对账"]
    AUDIT --> GUIDE["dev-guide.md / Refactor.md / README_EN.md / 源码注释修正"]
    BFO --> GATE["7 项仓库门禁 + vue-tsc + eslint + vitest"]
    INDEX --> GATE
    GUIDE --> GATE
```

---

## 五、性能指标

未实测（纯文档与注释对账，不涉及运行时逻辑）。

---

## 六、测试方案

### Agent 已执行
- 全套 7 项仓库门禁（`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`）与 `Scripts/tests` 回归。
- 改动源码注释文件的 `npx vue-tsc --noEmit` 与 `npx eslint --max-warnings=0`。

### 待用户实机验证
- 无（纯文档与注释更新，不涉及页面交互变更）。

---

## 七、变更文件清单

- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-docs-and-todo-reconciliation.md`：本维护日志（新增）。
- `Docs/TODO/bugfix-optimization-plan.md`：销项已落地/消失的 6 项历史账并更新 P3-3 状态。
- `Docs/TODO/README.md`：同步 10 份方案归档与索引状态。
- `Docs/TODO/archive/*` & 原路径转向页：归档 10 份已完成/被取代/失效方案。
- `Docs/Guide/project-structure.md`：同步 `TODO/`、`archive/` 与 `26-12/` 目录清单，清除重复行。
- `Docs/Guide/dev-guide.md`：对齐现行三领域与 TS 规范。
- `Docs/Refactor.md`：标注为已落地的历史草案并链接现行结构文档。
- `Docs/README_EN.md`：同步 `V3.7.32`、版本表与英文修正。
- `frontend/index.html`：更新头部注释版本号与日期。
- `frontend/src/domains/common/utils/viewScaleConverter.ts`、`viewScale/*.ts`、`agentCapabilityRegistry.ts`、`unifiedActionRouter.ts`、`useCesiumDrawMeasure.ts`、`useCesiumRouteRendering.ts`、`useCesiumRenderMode.ts`：修正注释中的文档路径引用。
- `README.md`、`Docs/Guide/CHANGELOG.md`：更新三处版本号至 `V3.7.33` 并追加条目。

---

## 八、遗留与风险

1. 代码与静态资源债务（`api/backend.ts` 废弃壳、冗余静态文件、BootCDN Font Awesome 与 `--ctp-*` 令牌等）将在后续第 2、第 3 批集中处理。
2. L3 架构级遗留项（`cesium.d.ts` 去 `any`、`ControlsPanel` 域归属、Agent 图层命令链、`TOCPanel` 拆分等）将在第 4 批输出方案等待用户批准。
