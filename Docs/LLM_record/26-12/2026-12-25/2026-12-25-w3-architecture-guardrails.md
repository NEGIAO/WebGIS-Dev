# W3 组织架构治理与防腐化门禁

## W3-A：消除全部循环依赖并删除遗留兼容出口
- **目标**：前端循环依赖 SCC `2 → 0`；迁移全部 11 处 `@/stores` 聚合桶调用并删除 `frontend/src/stores/index.ts`、`frontend/src/utils/index.ts`（零新增 re-export 兼容垫片）。
- **决策与方案**：
  1. `domains/ol/tile-source/`：将自动探测编排函数（`detectCustomTileServiceKind` / `createAutoTileSourceFromUrl`）从 `xyzSource.ts` 拆入新 `autoTileSource.ts`，打破 `wmtsSource.ts ↔ xyzSource.ts` 环。
  2. `domains/cesium/modules/planar-route/utils/wayLine/`：抽出纯类型与常量 `types.ts`，打破 `wayLine/{geometry,scan,path}.ts ↔ wayLineCalc.ts` 环与 `geometry → scan` 反向依赖。
  3. 迁移全部 11 处 `@/stores` 导入至各域 store 深路径并物理删除 `stores/index.ts` 与 `utils/index.ts`（`utils/index.ts` 已实测零引用）。
  - **决策记录（隐藏跨域走私治理）**：
    - 选项：A）将零 `ol`/`cesium` 依赖的 `useLayerStore` / `useFeatureStyleStore` / `useSwipeConfigStore` / `layer/` 从 `domains/ol/stores/` 迁至 `domains/common/layer-tree/stores/`；B）保留在 `domains/ol/stores/` 并另建端口抽象层。
    - 选择：选项 A。
    - 理由与回滚：彻底消除经 `@/stores` 绕过 `CheckDomainDeps.py` 的跨域走私，零兼容垫片、零运行时开销；如需回滚，直接 `git revert` W3-A 提交即可。
- **验收**：前端/后端值导入 SCC 均为 0，新增 `frontend/tests/ol/autoTileSource.test.ts`，全套门禁与前后端测试全绿。
- **改后数据与结果（Automated Verified）**：
  - 前端循环依赖 SCC：`2 → 0`；后端顶层 AST SCC：`0 → 0`。
  - 已物理删除 `frontend/src/stores/index.ts`（及空目录 `src/stores/`）与 `frontend/src/utils/index.ts`；6 个零 `ol`/`cesium` 依赖文件归位至 `domains/common/layer-tree/stores/`；零新增 re-export 兼容垫片。
  - 包体积棘轮顺带收紧：`home_view_gzip_kb` `276.13 → 274.61 kB`（`-1.52 kB`），`cesium_container_gzip_kb` `208.93 → 208.90 kB`，`entry_closure_gzip_kb` `84.38 → 84.37 kB`，`entry_js_gzip_kb` `23.48 kB` 持平。
  - 验证：8/8 仓库门禁全绿（`frontend-structure` 953/953，`backend-structure` 182/182，`TODO` 46/46，`CheckDomainDeps` TOTAL: 0）；FE `typecheck`/`eslint --max-warnings=0`/`build`/`check:layer-definitions`/`check:basemap-catalog` 全绿，`vitest` `151 files / 1070 passed`（`autoTileSource.test.ts` 5/5 单跑通过，其余 150/150 在全量中通过）；BE `uv run pytest -q` `650 passed, 24 subtests`。
  - 潜在缺陷记录（不混入重构批，转 W5-A 处理）：`wmsSource.ts:27` 与 `wmtsSource.ts:26` 均对 `REQUEST=GetCapabilities` 返回 `true`，且 `autoTileSource.ts` 先调 `detectWmsByUrl`，导致 `SERVICE=WMTS&REQUEST=GetCapabilities` 被误判为 `wms`。

## W3-B：防腐化门禁与结构树升级
- **目标**：将 W3-A 收益固化为可重复门禁，接入 CI 与文档验证清单。
- **方案**：
  1. 新增 `Scripts/CheckArchGuardrails.py` + `Scripts/arch-guardrails-baseline.json`，检查 4 条规则：
     - 前后端值导入循环依赖硬性为 0（Tarjan SCC，FE 含 `.vue` `<script src>`，BE 顶层 AST 排除 `if TYPE_CHECKING:` 与函数内懒导入）；
     - 禁止 `frontend/src/utils/index.ts`、`frontend/src/stores/index.ts` 回归，并禁止新增纯 `export * from` 垫片（≥3 条通配重导出且无自有运行时声明，存量领域桶入基线白名单）；
     - 禁止无 `<script src>` 的 `.vue` 内联脚本 >150 非空非注释行；
     - 大文件棘轮：`.ts` >700 行（排除数据/语言包/生成着色器/`*.d.ts`）与非测试 `.py` >850 行（排除 `config/catalog.py`）只降不增且不得新增。
  2. 升级 `Scripts/CheckStructureTree.py`，补充同名文件计数校验（排除 `SUMMARIZED_DIR_SUFFIXES`），避免漏登记同名文件（如 `types.ts`/`index.ts`）。
  3. 补充 `Scripts/tests/test_maintenance_gates.py` fixture 单测，接入 `.github/workflows/pre-check.yml`、`AGENTS.md`、`Docs/Guide/dev-conventions.md` 与 `Docs/Guide/project-structure.md`。
- **验收**：9/9 门禁与 `Scripts/tests` 全绿。
- **改后数据与结果（Automated Verified）**：
  - `CheckArchGuardrails.py` 初始化基线并接入 `.github/workflows/pre-check.yml`、`AGENTS.md`、`Docs/Guide/dev-conventions.md`、`Docs/Guide/project-structure.md`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=28/28 · PY>850=5/5`。
  - `CheckStructureTree.py` 升级同名计数校验，捕获并修复 `frontend-structure.md` 2 处真实漂移（重复 `feng-shui-compass-svg.ts` 与漏登记 `viewScale/index.ts`），当前 `1017(953 唯一) / 1017(953 唯一) · 同名计数漂移 0`。
  - 验证：9/9 仓库门禁全绿；`python -m unittest discover -s Scripts/tests -v` `Ran 16 tests OK`（新增架构门禁 5 子场景与结构树同名计数漂移 fixture）。
