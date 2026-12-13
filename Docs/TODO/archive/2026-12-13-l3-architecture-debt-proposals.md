# 第四批 L3 架构级遗留技术债整治方案（待批准）

> 状态：✅ 已完成（V3.7.32 全量落地：L3-A/L3-B/L3-C/L3-D 已实施并验证通过）

- **日期**：2026-12-13
- **任务等级**：L3（跨引擎域边界、类型声明体系、核心视图拆分与命令契约演进）
- **前置批次**：Batch 1（V3.7.32 文档与 TODO 对账）· Batch 2（V3.7.32 废弃壳与静态资产清理）· Batch 3（V3.7.32 Font Awesome/`--ctp-*`/UI 门禁收紧）均已完成并全绿通过。
- **审批说明**：依据 `Docs/Force_command.md` §2.3 与 §3 规定，本文档仅提出方案与备选权衡，**未经用户明确批准前不对代码实施任何改动**。用户可整体批准，也可逐项勾选/调整实施方案与优先级。

---

## 总览：四项 L3 议题与优先级

| 编号 | 议题 | 核心问题 | 风险/影响面 | 建议优先级 |
|---|---|---|---|---|
| **L3-A** | `cesium.d.ts` 全量 `any` 迁回官方 TS 类型 | `devDependencies` 已装 `cesium@^1.146.0`（含 `Source/Cesium.d.ts`），但 `src/cesium.d.ts` 124 行全 `any` 声明覆盖模块解析，导致 30+ 三维模块失去编译期签名保护 | 仅编译期静态检查；`cesium-shim.ts` 运行时 CDN 懒加载不变 | **P1（高收益零运行时风险）** |
| **L3-B** | `ControlsPanel` 域归属迁移（`@ol/` → `@common/shell/`） | 全局工作区左栏导航与引擎分发外壳驻留在 `domains/ol/components/`，直接导入 `@ol/stores/useLayerStore` 与 4 个 `@ol/` 子面板 | 主页壳层重构 + 面板注册机制扩展，不改 UI 样式 | **P1（消除最核心的伪 `@ol/` 跨引擎外壳）** |
| **L3-C** | `Object.assign(this, ...)` 消除与 `TOCPanel` 分拆 | 4 个核心逻辑层存在 8 处 `Object.assign(this, ...)` 隐式混入（`TOCPanel.ts` 4 处）；`TOCPanel.vue` 2059 行 / `LayerControlPanel.vue` 2803 行 / `CesiumToolPanel.vue` 3025 行耦合沉重 | 大规模组件重构，须严格守住事件、属性与 TOC 双引擎行为契约 | **P2（分阶段推进）** |
| **L3-D** | `MapCommandBus` 3D 图层导出补齐与 `src/lib/` 边界收敛 | `exportLayerGeoJson` 仍仅支持 `['ol']`；`cloud/lib` 与内嵌三方源码滞留业务域 vs `src/lib/` 规划（原 `P3-5`）长期悬置 | 涉及 Agent 工具能力面扩展及目录迁移门禁重写 | **P3（按需决策）** |

---

## 议题一（L3-A）：`cesium.d.ts` 迁移至官方 Cesium TypeScript 类型

### 1.1 现状诊断

- `frontend/package.json` 的 `devDependencies` 已存在 `"cesium": "^1.146.0"`，磁盘上 `frontend/node_modules/cesium/Source/Cesium.d.ts`（及 20 份 `.d.ts`）已完整就绪，且版本与运行时 CDN `1.146` 对齐。
- 然而 `frontend/src/cesium.d.ts`（124 行）通过 `declare module 'cesium' { export type Cartesian2 = any; export const Cartesian2: any; ... }` 用 `any` 屏蔽了所有成员检查。
- 同时 `frontend/vite.config.ts` 将 `'cesium'` 运行时 alias 指向 `frontend/src/cesium-shim.ts`（保留 6s 延后预热与 CDN 注入，避免把 ~6 MB Cesium 引擎打进构建包）。

### 1.2 备选方案对比

- **方案 A1（推荐：运行时保持 CDN `cesium-shim.ts`，编译期切向官方 `Source/Cesium.d.ts`）**：
  - 将 `src/cesium.d.ts` 中的 `any` 声明改为从官方类型重导出：`declare module 'cesium' { export * from 'cesium/Source/Cesium'; }`（或验证 `tsconfig.json` `paths` 不覆盖 Vite alias，保留全局扩展如 `window.CESIUM_BASE_URL`）。
  - 逐域修复 `domains/cesium/` 下暴露出来的真实类型错误（不新增 `any` 压制）。
  - **优点**：构建体积、首屏策略与运行时 CDN 逻辑零变化；30+ 个 Cesium composable 立即获得真实 API 签名与枚举提示。
  - **缺点**：切开 `any` 后预计会集中暴露几十至上百处隐藏类型不匹配（例如未声明属性或隐式 `Viewer` 子字段），需 1–2 个迭代分模块收口。
- **方案 A2（分模块渐进迁移）**：
  - 暂保留 `cesium.d.ts` 模块名，新增 `@/types/cesiumStrict` 指向 `cesium/Source/Cesium` 并逐文件迁移 import；全部迁移完毕后再替换 `declare module 'cesium'`。
  - **缺点**：迁移期同时存在两套类型入口，代码异味长周期并存。

### 1.3 架构流转

```mermaid
flowchart LR
    DEV["业务代码 import { Viewer, Cartesian3 } from 'cesium'"]
    TS["编译期 vue-tsc / IDE"]
    VITE["运行/打包期 Vite alias"]
    SHIM["src/cesium-shim.ts (CDN 懒加载 Proxy → window.Cesium)"]
    DTS["cesium/Source/Cesium.d.ts (v1.146.0 官方强类型)"]

    DEV --> TS
    DEV --> VITE
    TS -->|方案 A1: 移除 any 遮罩| DTS
    VITE -->|保持不变| SHIM
```

### 1.4 验收标准

- `frontend/src/cesium.d.ts` 不再含业务类/数学类 `= any` 导出（仅保留必需全局扩展或转发重导出）。
- `npx vue-tsc --noEmit` 0 错误、`npx vite build` 产物不含 npm `cesium` 运行时代码（仍走 `cesium-shim` CDN）。

---

## 议题二（L3-B）：`ControlsPanel` 域归属迁移（`domains/ol/` → `domains/common/shell/`）

### 2.1 现状诊断

- `frontend/src/domains/ol/components/ControlsPanel.{ts,vue}` 被 `app/HomeView.{ts,vue}` 直接作为主页面左侧控制栏使用，并接收 `engine: 'ol' | 'cesium'` prop；3D 模式下通过 `createRegisteredDomainPanel('cesium-draw-measure')` 渲染三维面板。
- 但由于文件仍在 `domains/ol/components/`，它同时直接耦合了：
  1. `@ol/stores/useLayerStore`（用于卷帘激活状态或图元交互状态读取）；
  2. 四个 `@ol/` 子面板静态懒加载入口：`AdministrativeDivisionPanel`、`DrawPanel`、`MeasurePanel`、`SpatialAnalysisPanel`。
- `SidePanel.vue`（已位于 `@common/shell/`）也有类似的 `@ol/` 懒加载耦合遗留（`bugfix-optimization-plan.md` §P3-7 登记的路线规划面板按需挂接）。

### 2.2 建议方案

- **目标**：将工作区左栏导航外壳迁回 `@common/shell/ControlsPanel.{ts,vue}`，使其彻底引擎中立（Strict `common -> ol = 0`、`common -> cesium = 0`）。
- **步骤**：
  1. 在 `domains/common/shell/domainPanelRegistry.ts` 中扩展已有的面板注册槽位，为 `'ol-administrative-division'`、`'ol-draw'`、`'ol-measure'`、`'ol-spatial-analysis'` 建立注册器。
  2. 在组合根 `app/HomeView.ts` 启动阶段统一向 `domainPanelRegistry` 注册 2D `@ol/` 与 3D `@cesium-domain/` 面板（与现有 `cesium-draw-measure` 同一模式）。
  3. 抽离 `ControlsPanel.ts` 中对 `@ol/stores/useLayerStore` 的直接读取，改为通过 `props` / `useAppStore` / 注册回调或 `@common/` 接口契约传入。
  4. 将 `ControlsPanel.{ts,vue}` 移至 `domains/common/shell/`，同步更新 `HomeView.ts` 导入与 `frontend-structure.md`、`CheckDomainDeps.py`。

```mermaid
flowchart TB
    ROOT["app/HomeView.ts (唯一合法双域组合根)"]
    REG["common/shell/domainPanelRegistry"]
    CP["common/shell/ControlsPanel.{ts,vue} (引擎中立外壳)"]
    OL["domains/ol/ (Draw / Measure / Spatial / AdminDivision)"]
    CE["domains/cesium/ (CesiumDrawMeasurePanel)"]

    ROOT -->|注册 2D 子面板| REG
    ROOT -->|注册 3D 子面板| REG
    CP -->|按 engine 查槽位| REG
    REG -.->|运行时异步解析| OL
    REG -.->|运行时异步解析| CE
```

### 2.3 验收标准

- `CheckDomainDeps.py` 全量 0 违规，`ControlsPanel` 迁入 `domains/common/shell/` 后不再包含任何 `@ol/*` 导入。
- 2D / 3D 切换时各侧栏按钮与互斥子面板行为（绘制、测量、行政区划、空间分析、底图卷帘）与迁移前完全一致。

---

## 议题三（L3-C）：消除 `Object.assign(this, ...)` 隐式混入与 `TOCPanel` 巨型组件拆分

### 3.1 现状诊断

- **运行时动态混入风险**：代码扫描确认目前仍有 **4 个核心 `.ts` 实例类**合计 **8 处**使用 `Object.assign(this, ...)` 把 composable 返回字段直接拍平挂到 `this`（并配套数十行仅作占位的 `public foo!: ...` 声明）：
  - `TOCPanel.ts`（708 行）：4 处（`geocoding`、`dispatcher`、`fileUpload`、`sharedResources`）
  - `LayerControlPanel.ts`（830 行）：2 处（`Object.assign(this, catalog)` 等）
  - `CesiumToolPanel.ts`（637 行）：1 处（`useBasemapCatalogUi(...)`）
  - `AdminControlPanel.ts`（222 行）：1 处（`Object.assign(this, table, settings)`）
- **巨型单文件视图**：`TOCPanel.vue`（2059 行）同时承载图层树节点区、文件上传（SHP/GeoJSON/KMZ/TIFF/GLTF）、在线服务/WMS/WMTS/XYZ/ArcGIS 接入、天地图地名搜索、共享数据加载与向量样式编辑，模板与局部样式混在单文件内；另有 `CesiumToolPanel.vue`（3025 行）、`LayerControlPanel.vue`（2803 行）、`AdminControlPanel.vue`（2487 行）。

### 3.2 建议方案（两阶段独立推进）

- **阶段 1（类型安全收口：先消除 `Object.assign(this, ...)`）**：
  - 优先处理 `AdminControlPanel.ts`（1 处）与 `CesiumToolPanel.ts`（1 处）作为样板，随后处理 `LayerControlPanel.ts`（2 处）与 `TOCPanel.ts`（4 处）。
  - 两种可选写法供用户拍板：
    - **选项 A**：在 `.ts` Instance 类上以具名子对象字段挂载（如 `public upload = useTocFileUpload(...)`），模板微调为 `upload.xxx`，最简洁且 TS 推导零断点；
    - **选项 B**：在 `setup()` 中通过解构展开/显式代理 getter 暴露，或改为规范的组合式 `setup()` 返回对象（不改动 `.vue` 模板绑定，但须同步调整 `CheckVueParadigm.py` 范式门禁或维持 `class Instance` 字段显式转发）。
- **阶段 2（`TOCPanel` 按页签物理分拆）**：
  - 将 `TOCPanel.vue` 按四大内聚页签/区域拆为独立范式组件：`TOCLayerTreeSection`、`TOCUploadSection`、`TOCSharedResourceSection`、`TOCStyleQuickEditor`；`TOCPanel` 仅做外壳页签切换与 `LayerPropertiesDialog` 协调，单文件控制在 `< 600` 行内。
  - 若需扩大范围，后续可同模式评估 `LayerControlPanel.vue` 与 `CesiumToolPanel.vue`。

### 3.3 验收标准

- 阶段 1 完成后，全仓 `Object.assign(this, ...)` 清零，`vue-tsc --noEmit` 无需任何 `public xxx!: ...` 空断言兜底混入成员。
- 阶段 2 完成后，`CheckVueParadigm.py` 全绿通过，上传/排序/右键菜单/三维同步/样式应用行为 0 回归。

---

## 议题四（L3-D）：`MapCommandBus` 3D 图层导出补齐与 `src/lib/` 边界收敛评估

### 4.1 现状诊断

1. **Agent 工具双引擎差集**：在 `domains/common/chat/agent/MapCommandBus.ts` 中，图层管理命令 `setLayerVisibility`、`setLayerOpacity`、`zoomToLayer`、`soloLayer`、`removeLayer` 均已覆盖 `['ol', 'cesium']` 并绑定适配器，仅 `exportLayerGeoJson`（L34）停留在 `supportedViews: ['ol']`——因为 3D 侧现有导出现实通道（`exportData`）直接触发浏览器下载，缺少返回 GeoJSON 对象供 Agent 对话消费的无头序列化能力。
2. **`P3-5` 库级代码归口悬置**：`bugfix-optimization-plan.md` §P3-5 长期登记「将 `cloud/lib`、`cesium-navigation`、地形/粒子等内嵌三方源码迁至 `src/lib/`」，但历经多轮分域重构与 `bundle-shaders.mjs` 构建脚本绑定后，原目录（如 `domains/cesium/modules/cloud/lib/`）已形成稳态依赖链与路径脚本约定。

### 4.2 备选方案

- **针对 `exportLayerGeoJson`（3D 补齐）**：
  - 在 `domains/cesium/stores/cesiumLayers` / `cesiumLayerDataSerializer` 中新增纯内存 GeoJSON 提取通道（从 `CustomDataSource.entities` 提取 Polygon/Polyline/Point 与属性快照并受 `limit` 截断，**不触发文件下载**），注册到 `cesiumAdapter.exportLayerGeoJson`，让 `MapCommandBus.exportLayerGeoJson` 升级为 `['ol', 'cesium']`。
  - 对于无法无头序列化为 GeoJSON 的图层（3D Tiles / GLB / 栅格 GeoTIFF），返回结构化错误码 `UNSUPPORTED_LAYER_TYPE` 供 Agent 清晰向用户解释。
- **针对 `P3-5`（`src/lib/` 迁移 vs 原地闭环）**：
  - **选项 D1（推荐：放弃物理大搬迁，改为文档边界定界并关闭 `P3-5`）**：物理迁出 `cloud/lib/` 需联动改写 `bundle-shaders.mjs`、`CheckDomainDeps.py` 白名单、`tsconfig` 与数十个 shader/pipeline 相对路径，收益低于维护风险；改为在 `Architecture/` 标明各域内嵌三方模块清册并在 `bugfix-optimization-plan.md` 中规范销项。
  - **选项 D2（严格迁至 `frontend/src/lib/`）**：统一抽离独立包级目录并调整打包脚本。

---

## 请用户确认与拍板

请在回复中指明您希望推进的议题与偏好选项，例如：

1. **全部批准顺序执行**（或指定先执行 `L3-A` + `L3-B` + `L3-D`）；
2. **L3-A**：确认采用「保留 CDN `cesium-shim` + 编译期切换官方 `Source/Cesium.d.ts`」；
3. **L3-C**：确认「选项 A（具名子对象字段 `upload.xxx`）」还是「选项 B（保持模板零改动 + 明确转发）」，以及是否联动拆分 `LayerControlPanel` / `CesiumToolPanel`；
4. **L3-D**：确认 `P3-5` 是按「选项 D1 边界定界闭环」还是「选项 D2 实际迁入 `src/lib/`」。
