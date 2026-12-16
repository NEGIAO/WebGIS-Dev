# 2026-12-16 二维视图拖入坐标重建 3D Tiles ZIP 时给出「请切换三维视图」明确提示

## 日期与时间

2026-12-16 14:05（UTC+8）

## 任务等级

L2 常规（Bug 修复：新增三维专用数据识别纯函数模块、在公共导入链与 OL 导入链加入明确提示、补充回归测试与文档；不动目录/依赖/配置架构/DB）

> **版本说明**：当前 HEAD 仍为 V3.7.37，V3.7.38 整批改动尚未提交；本次修复并入同一未发布批次 V3.7.38，不单独递增版本号。

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：在二维（OpenLayers）视图拖入坐标重建 ZIP（内部为 `tileset.json` + `model.glb`，即 GeorefStudio 回注生成的 3D Tiles 1.1 包），顶部弹出错误 `拖拽导入导入失败：Unsupported GeoJSON type: undefined`；用户无法从报错得知该数据仅支持三维视图。
- **根本原因**：
  1. 二维拖拽导入走 `useLayerDataImport.importUploadInternal` → `useGisLoader.dispatch`；`flattenUploadInput` 把 ZIP 展开为 `tileset.json`（ext=json）与 `model.glb`（ext=glb，被 `isSupportedExt` 过滤且为 nested 静默跳过）；
  2. `tileset.json` 被当作普通 JSON/GeoJSON 资源送入 `buildSingleUploadPayload`，读取后仅做坐标系探测就产出 `{ type: 'json' }` 载荷；
  3. 随后 `dispatchGisData` 的 `geojson/json` 分支与 `archiveProcessor` 的 `geoJsonTasks` 同样不区分 3D Tiles 根文件，产出 `kind: 'geojson'` packet；
  4. 最终 OL `readGeoJsonCooperatively` 调 `ol/format/GeoJSON.readFeatures()` 读取没有 `type` 字段的 `tileset.json`，抛出底层错误 `Unsupported GeoJSON type: undefined`；
  5. 现有代码没有任何「3D Tiles / GLB 仅支持三维视图」的识别与引导提示。
- **受影响模块**：公共数据导入层（新增识别模块 `threeDOnlyData.ts`、`useGisLoader.ts`、`dataDispatcher.ts`、`archiveProcessor.ts`）、OL 导入管线（`vectorImportPipeline.ts`）、测试与文档。Cesium 三维导入链路（`loadTilesetFromZip`）本身正常，零改动；后端/部署面零触碰。

## 候选方案对比 → 选定方案

1. **在 OL `readGeoJsonCooperatively` 捕获异常改写文案**：只能兜住 OL 读取点，其他入口（`dispatchGisData` 直接调用、`parseUploadedVector`、归档批量包）仍会产出错误 GeoJSON packet，且无法区分坐标重建包与普通 3D Tiles。**否决**。
2. **仅在 2D 拖拽 drop 事件里按文件名后缀拦截**：拖拽入口与上传区/文件夹/TOC 上传共用，入口分散且 ZIP 内文件名不可见，容易漏。**否决**。
3. **公共导入链识别 + 明确提示（选定）**：
   - 新增纯函数模块 `frontend/src/domains/common/data-import/threeDOnlyData.ts`：识别 3D Tiles 根 JSON（`asset` + `root` 对象）、坐标重建标记（`asset.extras.georef` 对象，与 Cesium `isGeoreferencedTileset` 同口径）、`tileset.json` 文件名与 `.glb/.gltf` 扩展名，统一生成带稳定 `code: CESIUM_ONLY` 的错误与中文提示；
   - `useGisLoader.buildSingleUploadPayload`：JSON 读取后先判定 3D Tiles 根文件（坐标重建包给出「坐标重建 3D Tiles 数据包」提示，普通 3D Tiles 给出通用提示），GLB/GLTF 直接给出三维模型提示；`dispatch` 将顶层 `.glb/.gltf` 纳入处理（不再落入「已跳过不支持文件」），嵌套 GLB 仍静默跳过；
   - `dataDispatcher` JSON 分支、`archiveProcessor` 的 `geoJsonTasks`、`vectorImportPipeline.parseUploadedVector` JSON/ZIP 分支同步加同口径守卫，保证任意入口都不会再把 `tileset.json` 当 GeoJSON 解析；
   - 提示文案明确写出「仅支持三维场景加载，请切换到三维视图后拖入浏览」。

## 影响范围

二维视图（及公共 `useGisLoader`/`dispatchGisData` 消费方）导入 3D Tiles / 坐标重建 ZIP / GLB 时的错误提示与错误分类；普通 GeoJSON/KML/SHP/TIF/CSV/WKT 导入路径与三维导入路径不变。

## Mermaid（§2.9：≥3 文件协同）

```mermaid
flowchart LR
    Z[2D 拖入坐标重建 ZIP<br/>tileset.json + model.glb] --> F[flattenUploadInput<br/>展开为 json + glb]
    F --> B[useGisLoader.buildSingleUploadPayload<br/>JSON 读取后识别 3D Tiles 根文件]
    B --> H[threeDOnlyData.ts<br/>describeTilesetHint / isGeorefTilesetRootJson]
    H --> E[createThreeDOnlyError<br/>code=CESIUM_ONLY + 请切换三维视图]
    E --> R[dispatch errors → 导入管线失败项]
    R --> M[message.error<br/>明确提示切换到三维视图]
    D[dispatchGisData JSON 分支] --> H
    A[archiveProcessor geoJsonTasks] --> H
    V[vectorImportPipeline JSON/ZIP 分支] --> H
```

## 修改内容

1. 新增 `frontend/src/domains/common/data-import/threeDOnlyData.ts`：`THREE_D_ONLY_ERROR_CODE = 'CESIUM_ONLY'`、`isTilesetRootJson()`（`asset` + `root` 对象）、`isGeorefTilesetRootJson()`（`asset.extras.georef`，与 Cesium `isGeoreferencedTileset` 同口径）、`isTilesetJsonName()`、`is3DModelExtension()`（支持扩展名/文件名/路径）、`describeTilesetHint()`、`describe3DModelHint()`、`createThreeDOnlyError()`；文案区分坐标重建 3D Tiles、普通 3D Tiles 与 GLB/GLTF，统一提示「仅支持三维场景加载，请切换到三维视图后拖入浏览」。
2. 修改 `frontend/src/domains/common/data-import/useGisLoader.ts`：`buildSingleUploadPayload` 对 glb/gltf 直接抛 `CESIUM_ONLY` 提示，JSON 读取后先 `describeTilesetHint(raw, resource.path)` 再进入坐标系探测；`dispatch` 将顶层 `.glb/.gltf` 纳入 `supported`（不再落入「已跳过不支持文件」），同批含 `tileset.json` 时由 3D Tiles 提示统一代表整个数据包，包内嵌套 GLB 仍静默跳过；仅含三维模型的压缩包在兜底分支抛出三维模型提示。
3. 修改 `frontend/src/domains/common/data-import/dataDispatcher.ts`：`geojson/json` 分支读取后先判定 3D Tiles 根文件并抛出 `CESIUM_ONLY`；末尾对 glb/gltf 类型或文件名给出三维模型提示。
4. 修改 `frontend/src/domains/common/data-import/archiveProcessor.ts`：`geoJsonTasks` 遇到 3D Tiles 根文件时写入 `errors`（含 `code: CESIUM_ONLY` 与提示文案）并跳过 packet 构建，避免归档解包直调路径产出伪 GeoJSON。
5. 修改 `frontend/src/domains/ol/data-import/vector/vectorImportPipeline.ts`：`parseUploadedVector` 的 JSON 分支加 3D Tiles 守卫；ZIP 分支在无矢量 packet 时优先抛出调度器中的 `CESIUM_ONLY` 错误消息。
6. 新增 `frontend/tests/data-import/threeDOnlyImport.test.ts`（4 用例）：识别纯函数、坐标重建 ZIP 经 `useGisLoader.dispatch` 返回 `CESIUM_ONLY` 且不出现 `Unsupported GeoJSON`、普通 3D Tiles 与独立/压缩包 GLB 提示、`dispatchGisData` 直调与归档包路径提示。
7. 文档：`frontend-structure.md` 新增 `threeDOnlyData.ts` 条目并更新 `archiveProcessor.ts` / `dataDispatcher.ts` / `useGisLoader.ts` / `vectorImportPipeline.ts` 注释；`project-structure.md` 登记本日志；`README.md` V3.7.38 行与 `CHANGELOG.md` V3.7.38 条目补充本次修复；新增本日志。

## 修改原因

坐标重建 ZIP 与 3D Tiles 只能由 Cesium 三维场景加载，二维视图没有对应解析器；此前把它当 GeoJSON 解析导致底层错误 `Unsupported GeoJSON type: undefined`，用户无法判断原因与下一步操作。需要在公共导入链识别三维专用数据并给出明确、可操作的视图切换提示。

## 解决方案（实施步骤）

1. 先写本日志分析链与 Mermaid，再动代码。
2. 新增 `threeDOnlyData.ts` 识别与提示构造纯函数。
3. 在 `useGisLoader.ts`、`dataDispatcher.ts`、`archiveProcessor.ts`、`vectorImportPipeline.ts` 接入守卫与顶层 GLB/GLTF 提示。
4. 新增 `frontend/tests/data-import/threeDOnlyImport.test.ts` 回归（识别纯函数、ZIP/单文件/GLB/直接 dispatch/归档包各入口均给出三维视图提示且不出现 Unsupported GeoJSON）。
5. 更新结构树、README/CHANGELOG、项目结构日志树与本日志；运行测试、类型检查、ESLint 与门禁。

## 性能指标

未实测（仅 JSON 根文件结构判定，无额外网络/大文件解析开销）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/data-import/threeDOnlyImport.test.ts`：**4 passed**（识别纯函数、坐标重建 ZIP 经 `useGisLoader.dispatch`、普通 3D Tiles/独立与压缩包 GLB、`dispatchGisData` 直调与归档包）。
- `npx vitest run tests/data-import/threeDOnlyImport.test.ts tests/data-import/gisIntake.test.ts tests/data-import/gisResourceBudget.test.ts tests/data-import/importPipeline.test.ts`：**4 文件 33 passed**（既有上传/导入管线回归无回归）。
- `npx vitest run`（全量）：**96 文件通过 / 1 失败，742 passed / 1 failed**；唯一失败为 HEAD 存量 `tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言（与本次无关，未越权修改）。
- `npx vue-tsc --noEmit`：通过；改动与新增文件 `eslint`：通过。
- 门禁：`CheckStructureTree.py` ✅ 910/910、`CheckConfigRegistry.py` ✅、`CheckVersionConsistency.py` ✅ V3.7.38、`CheckDocumentation.py` ✅、`CheckDomainDeps.py` ✅ 0、`CheckVueParadigm.py` ✅、`CheckUiConventions.py` ✅、`backend/scripts/check_app_import.py` ✅ 137 路由；`git diff --check` 通过；红线扫描仅命中已知假阳性 `maxRayDist`（`maxRayDistance`），`deploy/.env` 基线未被破坏。

### 待用户实机验证

1. 在二维视图拖入坐标重建 ZIP（`tileset.json` + `model.glb`）：顶部应提示「检测到坐标重建 3D Tiles 数据包（tileset.json + GLB），该数据仅支持三维场景加载，请切换到三维视图后拖入浏览。」，不再出现 `Unsupported GeoJSON type: undefined`。
2. 同一 ZIP 拖入三维视图：应正常加载（Cesium `loadTilesetFromZip` 路径未改动），保持原始材质与地理坐标锁定。
3. 二维视图拖入普通 3D Tiles ZIP 或独立 `tileset.json`：提示「检测到 3D Tiles 数据…请切换到三维视图」。
4. 二维视图拖入 `.glb/.gltf`（或仅含模型文件的 ZIP）：提示「检测到三维模型…请切换到三维视图」。
5. 二维视图继续拖入普通 GeoJSON/KML/KMZ/SHP/ZIP（含多数据集）/TIF：导入行为与提示无回归。

## 变更文件清单

- 新增 `frontend/src/domains/common/data-import/threeDOnlyData.ts`：三维专用数据识别与提示构造纯函数。
- 修改 `frontend/src/domains/common/data-import/useGisLoader.ts`：二维上传载荷解析拦截 3D Tiles 根文件与 GLB/GLTF 并给出提示。
- 修改 `frontend/src/domains/common/data-import/dataDispatcher.ts`：JSON/GLB 分支三维专用数据守卫。
- 修改 `frontend/src/domains/common/data-import/archiveProcessor.ts`：归档包 `geoJsonTasks` 记录 `CESIUM_ONLY` 错误而非伪 GeoJSON。
- 修改 `frontend/src/domains/ol/data-import/vector/vectorImportPipeline.ts`：JSON/ZIP 分支三维专用数据提示。
- 新增 `frontend/tests/data-import/threeDOnlyImport.test.ts`：三维专用数据提示回归。
- 修改 `Docs/Guide/frontend-structure.md`：登记新文件与模块注释更新。
- 修改 `Docs/Guide/project-structure.md`：登记本日志。
- 修改 `README.md`：V3.7.38 版本行补充本次修复（版本号不变）。
- 修改 `Docs/Guide/CHANGELOG.md`：V3.7.38 条目补充「二维视图导入三维专用数据提示」与日志链接。
- 新增 `Docs/LLM_record/26-12/2026-12-16/2026-12-16-3d-only-import-hint-in-2d.md`：本日志。

## 遗留与风险

- 二维视图仍不支持真正加载 3D Tiles/GLB（本次只改为明确提示，不新增二维解析器）；提示依赖 `tileset.json` 的 `asset`+`root` 结构或文件名，若用户把 3D Tiles 根文件改成其他名字且结构不完整，会落入普通 JSON 解析错误，仍不会误报成 GeoJSON 成功。
- 普通 JSON 文件恰好命名为 `tileset.json` 但并非 3D Tiles 时，会收到「3D Tiles 数据」提示而非 GeoJSON 解析错误（概率极低，可接受）。
- 提示文案为硬编码中文，与公共导入层现有错误文案一致；如需英文界面本地化，后续可统一迁移到 locale。
- 沙盒未实机拖拽浏览器验证，真实拖拽/上传区/文件夹三种入口的最终 toast 文案待用户实机确认。
- 本批 V3.7.38 仍未提交（HEAD V3.7.37），本次修复并入同一批次，未新增版本号；若用户希望单独发版可改为 V3.7.39。
