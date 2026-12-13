# L3 架构级技术债整治：Cesium 真类型、ControlsPanel 迁域、TOCPanel 拆分与 3D 无头导出（V3.7.36）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 13:52
- **任务等级**：L3（跨引擎域边界重构、类型系统迁移、巨型组件拆解与命令契约双引擎补齐）
- **本次版本**：V3.7.35 → **V3.7.36**

---

## 一、问题分析

1. **核心症状**：
   - `frontend/src/cesium.d.ts`（124 行）以全量 `any` 覆盖 `declare module 'cesium'`，令 `domains/cesium/` 与跨引擎适配器失去编译期签名校验。
   - `ControlsPanel.{ts,vue}` 作为全站左侧主控制栏却驻留 `domains/ol/components/`，直接依赖 `@ol/stores/useLayerStore` 与 4 个 `@ol/` 子面板，形成跨引擎反向挂载。
   - 4 个核心组件逻辑层（`TOCPanel.ts`、`LayerControlPanel.ts`、`CesiumToolPanel.ts`、`AdminControlPanel.ts`）合计 7 处（含 4 处 TOC）`Object.assign(this, ...)` 隐式混入，破坏 TS 静态检查；`TOCPanel.vue` 达 2059 行、耦合上传/共享资源/样式/绘制/树动作于一体。
   - `MapCommandBus.ts` 中 `exportLayerGeoJson` 仍仅支持 `['ol']`，3D 侧缺少无头 GeoJSON 导出能力；`bugfix-optimization-plan.md` §P3-5（`src/lib/` 迁出）长期悬置。
2. **根本原因**：早期分域与 CDN shim 迁移期间为求稳保留了过渡边界与隐式混入，且 `exportLayerGeoJson` 未复用 Cesium 既有的矢量序列化能力。
3. **受影响模块**：`cesium.d.ts`、`domains/cesium/modules/{analysis,route-fly,planar-route}`、`vendors/cesium-navigation`、`domains/common/shell/{ControlsPanel,domainPanelRegistry}`、`app/{HomeView,composables/useHomeLayerAndMapRouting,composables/useHomeEngineSwitch}`、`domains/common/layer-tree/components/{TOCPanel,TOCStyleTab,TOCUploadAndSharedSection}`、`LayerControlPanel.ts`、`CesiumToolPanel.ts`、`AdminControlPanel.ts`、`MapCommandBus.ts`、`mapCommand/{shared,olAdapter,cesiumAdapter}`、`cesiumLayers.ts`、`useCesiumLayerAdapter.ts`。

---

## 二、修改内容

1. **L3-A：`cesium.d.ts` 桥接至官方 Cesium TypeScript 类型**：
   - 清空 `frontend/src/cesium.d.ts` 的 124 行手工 `= any` 声明，改为复用 `devDependencies` 中 `cesium@^1.146.0` 官方 `Source/Cesium.d.ts` 类型，仅增强 `cesiumReady`、`ensureCesiumLoaded`、`CESIUM_BASE_URL`、`getActiveCesiumBaseUrl` 与 `default` 命名空间；运行时维持 `vite.config.ts` → `cesium-shim.ts` CDN 懒加载不变。
   - 修复真类型暴露的问题：`routeSerialize.ts` 类型守卫过滤 `null`、`cesiumAdapter.ts` 收窄 `frustum` 的 `'fovy' in frustum` 分支、`visibilityAnalysis.ts` 与 `cesium-navigation`（`loadView.ts`、`ResetViewNavigationControl.ts`、`Utils.ts`）补充私有 API/返回值契约，`planar-route/` 18 个文件改用精确命名类型导入。
2. **L3-B：`ControlsPanel` 迁入 `@common/shell/` 与依赖倒置解耦**：
   - 将 `ControlsPanel.{ts,vue}` 从 `domains/ol/components/` 迁至 `domains/common/shell/`，在 `domainPanelRegistry.ts` 新增 `'ol-administrative-division'`、`'ol-draw'`、`'ol-measure'`、`'ol-spatial-analysis'` 槽位并由组合根 `HomeView.ts` 统一注册。
   - 移除 `@ol/stores/useLayerStore` 直接导入，改由 `swipeEnabled` prop 与 `'disable-basemap-swipe'` emit 经 `HomeView` / `useHomeLayerAndMapRouting` 闭环控制。
3. **L3-C：全仓 `Object.assign(this, ...)` 消除与 `TOCPanel` 拆分**：
   - 将 `CesiumToolPanel.ts`、`LayerControlPanel.ts`、`AdminControlPanel.ts`、`TOCPanel.ts` 中全部 `Object.assign(this, ...)` 替换为显式强类型成员赋值或显式 setup 导出，并移除 `AdminControlPanel.ts` 与 `TOCPanel.ts` 中全部 `(this as any)` 强转。
   - 从 `TOCPanel.{ts,vue}` 拆出两个独立范式子组件：[TOCUploadAndSharedSection.{ts,vue}]（拖拽/点选上传、CRS 预设、进度条、共享资源树）与 [TOCStyleTab.{ts,vue}]（色卡模板、颜色与透明度/线宽编辑、三路样式分发）；`TOCPanel.vue` 从 2059 行收敛至 1163 行，UI 十六进制色值门禁进一步降至 `761`。
4. **L3-D：`exportLayerGeoJson` 3D 无头补齐与 `P3-5` D1 闭环**：
   - 在 `useCesiumLayerAdapter.ts` 增加无头 `serializeGeoJson(id)`，并在 `cesiumLayers.ts` 暴露 `exportGeoJsonText(id)`（非矢量类型明确返回 `unsupported-type`）。
   - 在 `mapCommand/shared.ts` 提取共用 `buildExportGeoJsonCommandResult` 供 `olAdapter.ts` 与 `cesiumAdapter.ts` 复用；在 `cesiumAdapter.ts` 实现 `exportLayerGeoJson`（对 3D Tiles/GLB/GeoTIFF 等返回 `UNSUPPORTED_LAYER_TYPE`），并在 `useHomeEngineSwitch.ts` 与 `MapCommandBus.ts` 将 `exportLayerGeoJson` 升级为 `['ol', 'cesium']`。
   - 新增 3 例回归单测 [exportLayerGeoJson.test.ts](../../../../frontend/tests/cesium/exportLayerGeoJson.test.ts)；按方案 D1 在 `bugfix-optimization-plan.md` 定界关闭 `P3-5`。

---

## 三、修改原因与影响范围

- **原因**：消除类型遮罩（`any`）、伪跨引擎归属、运行时动态混入和双引擎命令盲区，降低核心面板与三维模块的长期维护成本。
- **影响范围**：前端三维静态类型体系、主页面左栏壳与子面板注册、TOC/图层控制/管理后台组件装配及 Agent `exportLayerGeoJson` 指令总线；无后端接口与数据库结构变更。

---

## 四、解决方案

```mermaid
flowchart TB
    A["L3-A: cesium.d.ts 接入 Cesium 1.146 官方类型<br/>(保留 cesium-shim CDN 懒加载)"] --> B["全仓 vue-tsc 零错误<br/>拦截 frustum/null 隐患"]
    B --> C["L3-B: ControlsPanel 迁至 common/shell<br/>HomeView.ts 统一注册 2D/3D 子面板"]
    C --> D["CheckDomainDeps = 0"]
    D --> E["L3-C: 消除全仓 Object.assign(this, ...)<br/>拆出 TOCUploadAndSharedSection & TOCStyleTab"]
    E --> F["CheckVueParadigm 84=84 全绿<br/>hex 基线 768 -> 761"]
    F --> G["L3-D: shared.buildExportGeoJsonCommandResult<br/>+ cesiumLayers.exportGeoJsonText"]
    G --> H["MapCommandBus.exportLayerGeoJson<br/>支持 ['ol', 'cesium']"]
```

---

## 五、性能指标

- 运行时首屏打包体积无回退（`cesium` 仍仅通过 CDN `cesium-shim.ts` 延后加载，`vite build` 生产分片构建 4855 模块在 8.97s 完成，未将 npm `cesium` 源码打入产物）。
- `TOCPanel.vue` 从 2059 行缩减至 1163 行（-43.5%）；UI 门禁基线进一步收紧：`hardcoded_hex` `768 → 761`。

---

## 六、测试方案

### Agent 已执行
- `python Scripts/CheckUiConventions.py --update`：`{"z_index": 0, "select": 0, "inline_svg": 12, "hardcoded_hex": 761}`。
- `cd frontend && npx vue-tsc --noEmit`：0 错误。
- `cd frontend && npx eslint src tests --max-warnings=0`：0 错误、0 警告。
- `cd frontend && npx vitest run`：23 个测试文件、181 项用例全部通过（含新增 `tests/cesium/exportLayerGeoJson.test.ts` 3 项）。
- `cd frontend && npm run check:layer-definitions`（307 条定义）& `npm run check:basemap-catalog`（292 预设）：全部通过。
- `cd frontend && npx vite build --outDir "$env:TEMP\webgis-l3-build" --emptyOutDir`：4855 模块构建成功（8.97s，临时目录已清理）。
- `cd backend && .\.venv\Scripts\python.exe -m pytest -q`：310 passed、10 subtests passed。
- 全部 7 项仓库门禁与 `Scripts/tests`（11 项）复跑全绿。

### 待用户实机验证
- 主页左侧控制栏切换 2D/3D 模式下的绘制、测量、行政区划、空间分析与底图双屏卷帘开关；
- TOC 面板四个页签切换：文件/文件夹拖拽及 CRS 预设上传、共享资源扫描加载、样式色卡套用与滑块调节；
- 3D 模式下通过 AI Agent 对矢量图层执行 `export_layer_geojson`（`inline` 与下载）及对 3D Tiles 触发结构化不支持提示。

---

## 七、变更文件清单

- `frontend/src/cesium.d.ts`、`frontend/src/domains/cesium/{modules/analysis/visibilityAnalysis.ts,modules/route-fly/routeSerialize.ts,modules/planar-route/**,vendors/cesium-navigation/**}`：L3-A Cesium 真类型接入与类型错误修复。
- `frontend/src/domains/common/shell/{ControlsPanel.ts,ControlsPanel.vue,domainPanelRegistry.ts}`（删除 `domains/ol/components/ControlsPanel.{ts,vue}`）、`frontend/src/app/{HomeView.ts,HomeView.vue,composables/useHomeLayerAndMapRouting.ts}`：L3-B `ControlsPanel` 迁域与注册中心接线。
- `frontend/src/domains/common/layer-tree/components/{TOCPanel.ts,TOCPanel.vue,TOCUploadAndSharedSection.ts,TOCUploadAndSharedSection.vue,TOCStyleTab.ts,TOCStyleTab.vue}`、`frontend/src/domains/ol/layer/components/LayerControlPanel.ts`、`frontend/src/domains/cesium/components/CesiumToolPanel.ts`、`frontend/src/domains/common/user/components/AdminControlPanel.ts`：L3-C `Object.assign` 清零与 TOC 拆分。
- `frontend/src/domains/cesium/{composables/layers/useCesiumLayerAdapter.ts,stores/cesiumLayers.ts}`、`frontend/src/domains/common/chat/agent/{MapCommandBus.ts,mapCommand/shared.ts,mapCommand/olAdapter.ts,mapCommand/cesiumAdapter.ts}`、`frontend/src/domains/common/command-bus/GISCommander.ts`、`frontend/src/app/composables/useHomeEngineSwitch.ts`、`frontend/tests/cesium/exportLayerGeoJson.test.ts`：L3-D 3D 无头 GeoJSON 导出闭环与回归单测。
- `Scripts/ui-conventions-baseline.json`、`frontend/index.html`、`README.md`、`Docs/README_EN.md`、`Docs/Guide/{CHANGELOG.md,frontend-structure.md,project-structure.md}`、`Docs/TODO/{README.md,bugfix-optimization-plan.md,2026-12-13-l3-architecture-debt-proposals.md,archive/2026-12-13-l3-architecture-debt-proposals.md}`、`Docs/LLM_record/26-12/2026-12-13/2026-12-13-l3-architecture-cleanup.md`。

---

## 八、遗留与风险

1. 公共侧栏与巨型面板后续仍可继续下沉（例如 `CesiumToolPanel.vue` / `LayerControlPanel.vue` 按页签渐进分拆、`SidePanel.vue` 路线子面板走 `domainPanelRegistry` 登记）。
2. `exportLayerGeoJson` 的 3D 真机交互（含大要素 60k 字符截断与非矢量图层反馈）待在启用 WebGL 的浏览器实测确认。
