# 2026-12-13 修复「边框加入图层树」被误判为 CSV 导出

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号（V3.7.35）与阶段验证结果保留作过程记录，最终修复和验证见 [终审日志](2026-12-13-v3732-final-review-and-release-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 15:33
- **任务等级**：L2（Bug 修复）

## 一、问题分析

### 核心症状

用户反馈：在 TOC 右键点击「边框加入图层树」后，弹出警告「当前图层不支持 CSV 导出」，边框面图层没有加入图层树。

### 根本原因

`frontend/src/domains/common/layer-tree/menu/commandDispatcher.ts` 的命令分派顺序错误：

1. 菜单项 `EXPORT_EXTENT_LAYER` 的 key 是 `export-extent-layer`，以 `export-` 开头。
2. 分发器第 219 行的通用分支 `commandKey.startsWith('export-')` 先于第 279 行的 `EXPORT_EXTENT_LAYER` 专项分支命中。
3. 通用分支按 `resolveTocExportFormatFromCommand('export-extent-layer')` 求格式，无匹配的格式后缀，回落到默认 `csv`，产出 `export-layer-data` + `format: 'csv'`。
4. `contextActionManager.ts:201-205` 对栅格/瓦片图层判定 `canExportCSV === false`，弹出「当前图层不支持 CSV 导出」并 return true，事件不再向下传递。
5. 专项分支 `export-extent-layer` 永远不可达 → `useTreeActionDispatcher` → `handleExportLayerExtent` 链路整条被跳过 → 图层不入 TOC。

这与此前同文件第 53-55 行已记录过的「子菜单容器 key 命中 export- 前缀被兜底成 CSV」属于同一类缺陷：通用前缀兜底早于特判。

### 受影响模块

| 模块 | 影响 |
|---|---|
| `common/layer-tree/menu/commandDispatcher.ts` | 命令分派顺序（根因） |
| `common/layer-tree/actions/contextActionManager.ts` | CSV 能力检查与警告文案（被动触发点，无需修改） |
| `app/composables/useHomeTocAndAttributeActions.ts` | `handleExportLayerExtent` 落层链路（可达但未被触发，无需修改） |

### 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A（选定） | 把 `EXPORT_EXTENT_LAYER` 专项分支前移到通用 `export-` 兜底之前，并把兜底条件收紧为「确实以已支持导出格式结尾」 | 改动最小；同时消除未来任何 `export-*` 新命令被静默吞成 CSV 的同类隐患 |
| B | 把命令 key 改成不以 `export-` 开头（如 `add-extent-layer`）并全链路改名 | 牵涉协议、菜单、事件、路由多处，且属协议变更，风险大 |
| C | 在 `contextActionManager` 里对 raster 放行 CSV | 掩盖问题：即使放行，产出的仍是错误格式的导出，落层仍不发生 |

## 二、修改内容

1. `commandDispatcher.ts`：将 `TOC_MENU_COMMANDS.EXPORT_EXTENT_LAYER` 专项分派从文件末尾前移到通用兜底之前，产出 `export-extent-layer` 事件；删除原不可达分支。
2. 同文件：通用 `commandKey.startsWith('export-')` 兜底收紧为「前缀命中且以 `TOC_EXPORT_FORMATS`（csv/txt/geojson/kml）之一结尾」，避免后续新增的 `export-*` 业务命令被静默当成 CSV 导出；从 `protocol` 导入 `TOC_EXPORT_FORMATS`。
3. 新增 `frontend/tests/layer-tree/tocExtentCommand.test.ts`，4 例分派回归。
4. `contextActionManager.ts`、`useHomeTocAndAttributeActions.ts` 等下游链路**未改**：修复后事件自然沿既有链路走通。

## 三、修改原因

V3.7.34 新增命令与既有通用前缀兜底冲突，属命令协议层的顺序缺陷；修复点在分派入口一处，改动面最小，不触碰导出能力判定与落层业务逻辑。

## 四、影响范围

- TOC 右键菜单命令分派（common/layer-tree）。
- 影像/瓦片图层「边框加入图层树」入口恢复可用；CSV/TXT/GeoJSON/KML 导出命令行为不变（已由回归测试锁定）。

## 五、解决方案

选定候选 A。实施步骤：专项分支前移 → 收紧兜底条件 → 新增回归测试 → 全量测试 → 版本/CHANGELOG/结构树收口。未采用改名协议（B）或放宽 CSV 能力检查（C），理由见第一节对比表。

## 六、性能指标

未实测（纯命令分派逻辑调整，无性能相关改动）。

## 七、测试方案

### Agent 已执行

- `npm --prefix frontend test -- tests/layer-tree/tocExtentCommand.test.ts`：4 例通过。
- `npm --prefix frontend test`：29 文件 / 236 例全部通过（退出码 0；stderr 中的 Vue warn 来自既有 `tocTabState.test.ts`，与本改动无关）。
- `npm --prefix frontend run typecheck`：**未通过**。5 条 TS2339 均位于 `src/domains/common/components/CesiumExtentPicker.vue` 第 135/137/140/141 行（`spanText` / `previewStyle` / `sizeText` 属性不存在），属并行会话未提交改动，非本次修改文件；按 §2.5 不越权处理，列入遗留风险。
- `git diff -U0 -- <本次改动文件> | grep '^+' | grep -E 'z-index|#[0-9a-fA-F]{3,8}'`：无新增魔数/硬编码色值。
- `python Scripts/CheckConfigRegistry.py`：全部通过（B1–B4 / F1–F3 全绿）。
- `python Scripts/CheckStructureTree.py`：**未通过**——唯一漏登记项 `frontend/src/domains/common/data-import/utils/extentMetrics.ts` 是并行会话新增的未追踪文件（`git status` 为 `??`），不在本次改动范围；本次新增的 `tocExtentCommand.test.ts` 已在 `frontend-structure.md` 登记。按 §2.5 不越权处理，列入遗留风险。
- 未执行实机浏览器验证（沙盒不跑 Vite），待用户按下方步骤验证。

### 待用户实机验证

1. 启动 dev 服务，在二维模式导入任意影像/瓦片图层。
2. TOC 右键该图层 → 点击「显示影像边框」→ 再点「边框加入图层树」。
3. 预期：不再弹出「当前图层不支持 CSV 导出」；提示「已把「XXX」的边框作为面图层加入图层树」；TOC 出现 `XXX-边框` 面图层，可显隐、导出 GeoJSON/KML。
4. 顺带回归：同一 TOC 对矢量图层右键「导出数据 → CSV」仍正常导出。

## 八、变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/layer-tree/menu/commandDispatcher.ts` | 修复命令分派顺序；收紧 export 前缀兜底 |
| `frontend/tests/layer-tree/tocExtentCommand.test.ts` | 新增 4 例分派回归 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-fix-export-extent-layer-command.md` | 本日志 |
| `Docs/Guide/CHANGELOG.md` | V3.7.35 条目 |
| `Docs/Guide/frontend-structure.md` | 新增测试文件登记 |
| `README.md` | 版本号三处 + 版本演进表 |

## 九、遗留与风险

1. `vue-tsc` 现存 5 条错误集中在 `CesiumExtentPicker.vue`（并行会话未提交改动），本次未触碰；需该任务负责人收口，否则 CI 类型检查仍会失败。
2. 「边框加入图层树」目前仍只支持二维图层（`handleExportLayerExtent` 对非 `ol` 引擎提示"边框导出目前仅支持二维图层"）；三维侧补齐不在本次范围。
3. 结构树门禁因并行会话新增的 `frontend/src/domains/common/data-import/utils/extentMetrics.ts` 漏登记而未通过；需该任务负责人在 `frontend-structure.md` 补录，本次不越权修改。
4. 工作区存在大量其他未提交改动，本次仅修改上表所列文件，未执行任何 Git 写操作。
