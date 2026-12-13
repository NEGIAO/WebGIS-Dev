# 遗留技术债清理、配置门禁补盲、属性表 P2-4 与首屏主包瘦身（V3.7.32）

- **日期与时间**：2026-12-13 11:38
- **任务等级**：L2（常规多模块修复与优化；因 `V3.7.31` 已由并行底图浮层重构任务占用，按 `Force_command.md` §5 顺延为 `V3.7.32`）
- **版本归并**：按用户指令，本批暂存区（原 V3.7.31–V3.7.33）已统一归并为唯一正式版本 **V3.7.31**；本日志保留原文件名与正文作追溯链，正式版本号以根 `README.md` 为准

---

## 一、问题分析

1. **后端告警残留**：`uv run pytest -q` 输出 8 条告警，包含 4 处 Pydantic V1 弃用参数（`min_items`/`max_items`）、1 处 `httpx` `data=` 弃用及 `pytest-asyncio` 未显式声明 `asyncio_default_fixture_loop_scope`。
2. **配置门禁 F2 盲区**：`Scripts/CheckConfigRegistry.py` 只扫描直接 `import.meta.env.VITE_*` 与旧路径 `vite.config.js`，对 `publicRuntime.ts` 经 `positiveNumberEnv('VITE_...')` / `csvEnv('VITE_...')` 间接读取的 12 个键及 `vite.config.ts` 处于失明状态。
3. **属性表同步与导出局限（P2-4）**：`buildLayerDataset` 为每行预先序列化全字段 `searchText`，大图层导入/同步存在多余开销；拖拽列宽仅存会话内存，刷新丢失；CSV 导出只支持当前筛选视图，无法一键导出全部行。
4. **首屏主包体积偏大**：`vite build` 下 `HomeView-*.js` 达 `1,278.02 kB`（gzip `353.31 kB`），主因是 `ol-mapbox-style` 被 3 个 OL 底层模块静态导入、部分非首屏子面板（罗盘 SVG / 宫位解释 / 卷帘控制器 / 行政区划面板）同步挂载，以及 `HomeView.ts`/`MapContainer.ts`/`AttributeTable.ts` 经 `@/stores` 14-store 聚合桶导入。
5. **TODO 文档滞后与 UI 基线待收紧**：`bugfix-optimization-plan.md` 中 `_get_user_today_usage_sync` 已于 V3.7.26 修复但未销项；UI 硬编码色值实测已降至 `827`，基线仍停在 `841`。

---

## 二、修改内容

1. **后端 Pydantic V2 与测试告警清零**：
   - `backend/api/agent_chat/schemas.py`（L140/L165/L186）与 `backend/domains/tiles/download/download.py`（L68）将 `min_items`/`max_items` 替换为 `min_length`/`max_length`。
   - `backend/tests/test_realtime_stats.py`（L608）将 `data=` 替换为 `content=`。
   - `backend/pyproject.toml` 新增 `[tool.pytest.ini_options]` 并固定 `asyncio_default_fixture_loop_scope = "function"`。
2. **配置门禁 F2 补盲与单测**：
   - `Scripts/CheckConfigRegistry.py` 新增 `--root` 参数、提取 `publicRuntime.ts` 中 `positiveNumberEnv`/`csvEnv`/`boolEnv`/`strEnv` 字面量 `VITE_*` 实参，并同时扫描 `vite.config.ts` 与 `vite.config.js`。
   - `Scripts/tests/test_maintenance_gates.py` 新增 `test_config_registry_f2_catches_helper_vite_keys` 与 `test_config_registry_f2_checks_vite_config_ts`。
3. **属性表 P2-4 性能与体验升级**：
   - `frontend/src/domains/common/attribute/stores/attrStoreHelpers.ts`：新增 `getRowSearchText()` 惰性物化检索文本并缓存；`computeDatasetSignature()` 改直接对 `featureId` / `geometryType` / `properties` 做 FNV-1a 哈希（不触发 `searchText` 物化）；新增 `loadPersistedFieldWidths` / `savePersistedFieldWidths`（`localStorage` 键 `webgis_attr_col_widths_v1`，50 图层 LRU，`[80, 600]` 钳制，异常静默降级）。
   - `frontend/src/domains/common/attribute/stores/useAttrStore.ts`：`matchesSearch` 改调 `getRowSearchText`；`setFieldWidth` 支持 `{ persist?: boolean }` 并新增 `persistActiveFieldWidths`。
   - `frontend/src/domains/ol/layer/components/AttributeTable.ts` / `.vue` + 中英文 `misc.ts`：拖拽过程 `persist: false`、松手落盘；单元格编辑后失效 `row.searchText`；导出按钮接入 `UiPopover` + `UiMenu` 支持「导出当前视图 / 导出全部行」双模式（纯 CSS Token，触屏 ≥40px）。
   - 新增单测 `frontend/tests/attribute/attrStoreP24.test.ts`（3 例）。
4. **HomeView 首屏主包拆包瘦身**：
   - `basemapLayerFactory.ts`、`vectorTileStyleAdapter.ts`、`olRemoteServiceAdapter.ts` 将 `ol-mapbox-style` 改在 async 分支动态 `await import('ol-mapbox-style')`。
   - `MapContainer.ts`/`.vue` 将 `FengShuiCompassSvg`、`PalaceExplanationPanel`、`MapSwipeController` 改 `defineAsyncComponent`（并补 `v-if="selectedPalace"`）；`ControlsPanel.ts`/`.vue` 将 `AdministrativeDivisionPanel` 改 `defineResilientAsync` 并补 `v-if="districtPanelVisible"`。
   - `HomeView.ts`、`MapContainer.ts`、`AttributeTable.ts` 移除对 `@/stores` 聚合桶的直接导入，改为模块直导。
5. **TODO 对账与 UI 基线收紧**：
   - 更新 `Docs/TODO/bugfix-optimization-plan.md` 销项记录，执行 `CheckUiConventions.py --update` 将色值基线从 `841` 收紧至 `827`。

---

## 三、修改原因与影响范围

- **原因**：消除可预见的框架弃用告警、封闭配置登记静态扫描盲区、降低大图层属性表初始化计算与提升用户工作流连续性，并压低主地图入口首屏 JS 传输体积。
- **影响范围**：后端请求 Schema 校验与 pytest 配置；仓库配置门禁脚本；公共属性表 store 与 OL 属性表浮动窗口；OL 底图矢量样式按需加载及首屏异步面板挂载；TODO 主规划表与 UI 约定基线。

---

## 四、解决方案与架构流向

```mermaid
flowchart LR
    subgraph 首屏拆包
        HV["HomeView / MapContainer / ControlsPanel"] -->|直导必需 store| ST["独立 Pinia Store"]
        HV -->|异步子面板| ASYNC["FengShuiCompass / Palace / Swipe / District"]
        OLM["MVT 样式渲染（async）"] -->|按需 import| OLMS["ol-mapbox-style 独立分包"]
    end
    subgraph 属性表 P2-4
        BLD["buildLayerDataset"] -->|不预序列化| ROW["AttrRow (searchText?: string)"]
        SIG["computeDatasetSignature"] -->|仅哈希 featureId+properties| ROW
        SRCH["有搜索词时 matchesSearch"] -->|首次惰性计算并缓存| ROW
        RESIZE["拖拽列宽结束"] -->|persistActiveFieldWidths| LS["localStorage (50图层 LRU)"]
        CSV["导出按钮 (UiPopover + UiMenu)"] -->|view / all| EXPORT["buildAttributeCsv"]
    end
```

---

## 五、性能指标（实测前后对比）

| 指标 | 优化前 | 优化后 | 变化 |
|---|---:|---:|---|
| `HomeView-*.js` 原始体积 | `1,278.02 kB` | `908.74 kB` | `-369.28 kB`（`-28.9%`） |
| `HomeView-*.js` gzip 体积 | `353.31 kB` | `265.27 kB` | `-88.04 kB`（`-24.9%`） |
| `OverviewMap-*.js` 原始体积 | `191.86 kB` | `111.62 kB` | `-80.24 kB` |
| 独立拆出按需分包 | — | `src(olms) 169.35 kB` / `compassSession 91.97 kB` / 4 个子面板 `10~12 kB` | 首屏按需延后加载 |
| `CheckConfigRegistry` 纳管 `VITE_` 键 | `13 个` | `25 个` | `+12 个`（消除 helper/vite.config 盲区） |
| `CheckUiConventions` 硬编码色值 | `841`（基线） | `827`（已收紧基线） | `-14` |
| 后端 `pytest` 告警数 | `8` 条 | `2` 条（仅第三方 `.venv` 库） | 仓库代码警告清零 |

---

## 六、测试方案

### Agent 已执行
- **后端**：`cd backend; uv run pytest -q` → **310 passed, 10 subtests passed**（仓库自身 Pydantic/httpx/asyncio 警告清零）。
- **门禁与门禁测试**：`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`（25 个 `VITE_` key）、`CheckDomainDeps.py`（TOTAL: 0）、`CheckVueParadigm.py`（81 组件）、`CheckUiConventions.py`（827）、`CheckVersionConsistency.py`、`Scripts/tests`（11 tests OK）全部通过。
- **前端**：`npx vue-tsc --noEmit` 0 错误；`npx eslint src tests --max-warnings=0` 0 告警；`npx vitest run` → **21 files / 173 passed**（含新增 `attrStoreP24.test.ts` 3 例）；`npm run build` 成功。

### 待用户实机验证
1. 打开 OL 任意矢量图层属性表：无搜索词正常滚动/排序 → 输入关键词检索正常；拖拽列宽后刷新页面再打开，确认列宽自动恢复。
2. 点击属性表「导出 CSV」下拉：分别在有筛选词与无筛选词下导出「当前视图」与「全部行」，核对行数与文件后缀。
3. 在 Network 面板观察主地图首屏请求：确认 `FengShuiCompassSvg`、`AdministrativeDivisionPanel`、`MapSwipeController` 及 `ol-mapbox-style` 均仅在触发对应功能时请求。

---

## 七、变更文件清单

- `backend/api/agent_chat/schemas.py`：Pydantic V2 `max_length` 替换 `max_items`。
- `backend/domains/tiles/download/download.py`：Pydantic V2 `min_length`/`max_length` 替换。
- `backend/tests/test_realtime_stats.py`：`httpx` `content=` 替换 `data=`。
- `backend/pyproject.toml`：补充 `asyncio_default_fixture_loop_scope = "function"`。
- `Scripts/CheckConfigRegistry.py`：支持 `--root`、`publicRuntime.ts` helper 提取与 `vite.config.ts` 扫描。
- `Scripts/tests/test_maintenance_gates.py`：新增 2 项 `CheckConfigRegistry` F2 阻断测试。
- `Scripts/ui-conventions-baseline.json`：收紧硬编码色值基线至 `827`。
- `frontend/src/domains/common/attribute/stores/attrStoreHelpers.ts`：`searchText` 惰性化、属性直算签名、列宽 `localStorage` 持久化。
- `frontend/src/domains/common/attribute/stores/useAttrStore.ts`：接入惰性检索与列宽持久化控制。
- `frontend/src/domains/ol/layer/components/AttributeTable.ts` & `.vue`：松手持久化列宽、单元格编辑清缓存、CSV 双模式导出菜单与直接 store 导入。
- `frontend/src/locales/zh-CN/misc.ts` & `en-US/misc.ts`：补充属性表 CSV 导出菜单中英文键。
- `frontend/tests/attribute/attrStoreP24.test.ts`：属性表 P2-4 专项单元测试（3 例）。
- `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts`、`vectorTileStyleAdapter.ts`、`frontend/src/domains/ol/services/olRemoteServiceAdapter.ts`：`ol-mapbox-style` 动态按需加载。
- `frontend/src/domains/ol/components/MapContainer.ts` & `.vue`、`ControlsPanel.ts` & `.vue`、`frontend/src/app/HomeView.ts`：非首屏子面板异步化及直导 store。
- `Docs/TODO/bugfix-optimization-plan.md`、`Docs/Guide/CHANGELOG.md`、`README.md`、本维护日志：对账销项与版本收口。

---

## 八、遗留与风险

1. 属性表 `>50 列` 场景的横向列虚拟化本次未展开，仅保留在 `bugfix-optimization-plan.md` P2-4。
2. 仓库死文件（`compass-metadata/` 2 文件、`njnu-media/` 2 冗余文件）及暂存区 `frontend - Shortcut.lnk` 仍待用户自主决定清理/取消暂存。
