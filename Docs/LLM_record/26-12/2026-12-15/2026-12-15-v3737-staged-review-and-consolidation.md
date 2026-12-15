# V3.7.37 暂存区代码审查、缺陷修复与版本归并

## 日期与时间

- 2026-12-15 15:17–15:45（Asia/Shanghai）。
- 任务等级：L2（暂存区代码审查、缺陷修复、文档/版本/文件树同步；不新增架构、不改依赖）。
- 用户明确指令：按 `Docs/Force_command.md` 审查暂存区代码；将本批多次不规范的提交信息整合为唯一版本 **V3.7.37**；修复潜在 Bug；更新相关文档与文件树；输出本次 commit message。**禁止任何 Git 写操作**（不 add/commit/stash/reset/checkout），所有修复留在工作区供用户查看 `git diff` 与提交前复核。
- 规范依据：§0（用户当前指令优先于 §5 的逐任务递增，并明确禁止 Git 写操作）、§2.1（版本控制决策权归用户）、§2.5（审查顺带发现只记录不越权扩大）、§2.9（L2 跨文件改动附 Mermaid 图）、§4（SSOT）、§6（日志规范）、§7（DoD）、§8（交接块）。

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

1. **版本口径分散**：暂存区 79 个文件（+2497/−560）混有 4 条过程版本（V3.7.37 / V3.7.38 / V3.7.39 / V3.7.40）与 4 份 2026-12-15 过程日志；README 三处写 V3.7.40、CHANGELOG 有四条独立条目，而 HEAD 为 V3.7.36。影响版本 SSOT、Vite 构建注入的 `__APP_VERSION__` 与交接导航。
2. **暂存区改动跨度大且部分无日志**：除 4 份过程日志覆盖的 TOC 标注兜底、大批量 KML 标注性能、大 KML 导入/视口性能、OL WebGL 大数据渲染外，暂存区还包含跨引擎 2D↔3D 导入与拖拽、统一 loading 结构化进度、坐标回注超时/进度、GeovisEarth token 更新；后几项未在 CHANGELOG/README 中登记，需在统一版本条目中补齐。
3. **暂存代码潜在缺陷（逐项复核结论）**：
   - **配置登记缺口**：新增 `VITE_UPLOAD_REQUEST_TIMEOUT_MS` 已写入 `deploy/.env` 与 `.env.example`、`publicRuntime.ts` 也已读取，但 `backend/config/catalog.py` 未登记，违反 §3「配置 key 登记前置」；`CheckConfigRegistry.py` 因只校验 `.env.example` 未报错，属门禁盲区。
   - **WebGL 内部属性外泄**：`portrayal_*` 运行时字段不再以下划线开头，`pickAutomaticLabelField` / `hasLabelableAttribute` 会把 `portrayal_Fill` 等当作业务可标注属性，导致无属性大图层错误关闭「图层名兜底」或被自动标注为样式色值；同类内部字段还会进入 OL 能力字段、属性查询信封、KML ExtendedData 导出。
   - **WebGL 原生样式快速路径越界**：`webglPropertyResolver` 在 `sourcePolicy === 'replace'` 或存在 `document.sourceStyles` sidecar 覆盖时仍使用 `_nativeWebGLStyles`，会绕过用户显式替换/来源 sidecar，样式结果与统一解析不一致。
   - **标注预算粗筛误拒**：`buildLabelOnlyStyle` 在 `resolveFeature` 之前用图层级 `maxLabels` 粗筛；当规则或要素覆盖提高 `maxLabels` 时，高预算要素可能在解析前被错误丢弃。
   - **metadata.labelField 判据过窄**：`layerHasLabelAttributes` / `metadataLabelAttributes` 把 `labelField: null` 一律视为「整层无可标注属性」，即使数据源后续要素含非候选业务属性；应仅在 `labelField` 为非空字符串时短路为 true，其余走 revision 缓存扫描。
   - **Cesium 静态锚点缓存漏判动态 position**：`isStaticAnchorEntity` 只检查 polygon/rectangle/polyline 几何属性；实体同时带动态 `entity.position` 时 `entityLabelAnchor` 优先取 position，缓存会冻结动态位置。
   - **Cesium 拖放越权触发**：`onDrop` 对不可转换/非二维来源的 TOC 图层仍会发出 `drop-ol-layer`（模板 `@dragover.prevent` 使 drop 可触发），与 `onDragOver` 接受条件不一致，导致无效图层弹「暂不支持」。
   - **3D→2D GeoJSON 投递失真**：`exportTo2D` 复用带元信息注入的 `serializeShapes`，生成 `${layerId}-${index}` 新 ID 并附加 `layerId/layerName/shapeType/vertexCount`，使 `featureOverrides`/`sourceStyles` 键失配且把导出元信息带入二维属性表。
   - **跨引擎文件句柄防御不足**：OL `exportUserLayerFor3D` 仅以 truthy 判断 `metadata.transferFile`（非 Blob 时会把损坏对象当 File）；`handleImportOlLayerTo3D` 文件名兜底可能产生 `.tif`；`fetchFileWithLoadingProgress` 读流异常/取消时未显式 `reader.cancel()`。
   - **坐标回注下载阶段进度条误导**：`restoreTif` 下载阶段拿不到 `Content-Length` 时 `total` 被清除但 `fraction` 沿用上传阶段的 100%，进度条卡在满格；应重置为 0。
   - **存量测试失败（非暂存引入）**：HEAD 的 `tests/cesium/cloudRenderBudget.test.ts` 期望 `smooth.layer0Coverage=0.28`，而 `cloudQualityPresets.ts` 当前为 `0.20`（V3.7.36 提交态已存在），全量测试 1 项失败。按 §2.5 不越权改云画质参数，仅记录并登记 TODO。

### 候选方案与选择

- 仅改 README 版本号：无法清除 CHANGELOG 归属分裂、无日志功能漏记与上述缺陷，舍弃。
- 重写暂存架构：超出审查范围且风险高，舍弃。
- 选定：保留全部暂存架构与代码主体，仅修审查证实的缺陷；版本口径按 SSOT 收敛为 V3.7.37 单一正式条目；同步架构/结构树/TODO 现行态描述并新增本审查日志；不触碰 Git 索引。

```mermaid
flowchart LR
    IDX[暂存区索引 79 文件] --> REVIEW[只读审查 + 定点修复（工作区）]
    REVIEW --> FIX[配置登记 / WebGL 属性与快速路径 / 标注预算 / Cesium 锚点 / 3D→2D 保真 / 进度修复]
    REVIEW --> DOC[README / CHANGELOG / 架构 / 结构树 / TODO / 审查日志]
    DOC --> SSOT[README 唯一版本 V3.7.37]
    SSOT --> GATE[类型 / 测试 / lint / 结构 / 配置 / 版本 / 红线]
    FIX --> WT[未暂存工作区改动 + 未跟踪审查日志]
    WT -.用户自行复核与 add.-> USER[用户提交 V3.7.37]
```

## 修改内容

### 1. 代码审查修复（仅工作区）

1. `backend/config/catalog.py`：登记 `VITE_UPLOAD_REQUEST_TIMEOUT_MS`（L1，默认 180000，坐标回注上传/处理/下载独立超时），补齐 §3 配置登记。
2. `frontend/src/domains/common/portrayal/resolve.ts`：`pickAutomaticLabelField` 过滤 `portrayal_*`，避免 WebGL 运行时字段参与自动标注/图层级属性判据。
3. `frontend/src/domains/ol/services/portrayal/olPresentationBinding.ts`：`olPresentationCapabilities.fields` 过滤 `_`/`$`/`portrayal_*`，能力声明不再暴露运行时字段。
4. `frontend/src/domains/common/layer-tree/actions/styledKmlExport.ts`：KML ExtendedData 过滤 `$` 与 `portrayal_*` 内部属性。
5. `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts`：矢量点击查询过滤 `_`/`$`/`portrayal_*`，识别面板不再显示内部字段。
6. `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`：
   - `featureHasLabelableAttribute` 跳过内部键；`layerHasLabelAttributes` 仅在 `metadata.labelField` 为非空字符串时短路为 true，其余按 source revision 缓存扫描；`metadataLabelAttributes` 同步收窄，避免 `labelField: null` 误判。
   - `webglPropertyResolver` 快速路径增加 `sourcePolicy !== 'replace'` 与无 `sourceStyles` 条件，replace/sidecar 场景回退统一解析。
   - `buildLabelOnlyStyle` 仅在无规则/要素覆盖时使用图层级预算粗筛；有覆盖或 `label.maxLabels` 与图层不同时按解析后的预算复检。
7. `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts`：`isStaticAnchorEntity` 优先检查 `entity.position.isConstant`，动态 position 不进入跨帧锚点缓存。
8. `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts`：`onDrop` 对存在 TOC 载荷但 `engine !== 'ol' || !convertible` 的拖拽直接忽略，与 `onDragOver` 接受条件一致。
9. `frontend/src/domains/ol/composables/useMapContainerActions.ts`：`exportUserLayerFor3D` 仅接受 `meta.transferFile instanceof Blob`，否则继续回退 `transferData` / `transferUrl`。
10. `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`：`handleImportOlLayerTo3D` 校验 `transferSource.file instanceof Blob` 并补 `safeName || 'raster'` 兜底。
11. `frontend/src/domains/common/data-import/fetchFileWithProgress.ts`：读流异常/取消时显式 `reader.cancel()` 释放底层连接。
12. `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：坐标回注下载阶段 `total` 缺失时把 `fraction` 重置为 0，避免进度条沿用上传阶段 100%。
13. `frontend/src/domains/cesium/utils/cesiumLayerSerialization.ts` + `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`：`serializeShapes`/`buildGeoJSONFeatureCollection` 新增 `SerializeOptions`（`preserveFeatureIds` / `includeMetaProperties`，默认保持原行为）；`exportTo2D` 使用保真模式，保留来源 Feature id 与纯业务属性，保证 `featureOverrides`/`sourceStyles` 键对齐且不把导出元信息带进二维属性表。
14. 回归测试：`frontend/tests/portrayal/labelTextFallback.test.ts`（`portrayal_*` 不参与标注与兜底）、`frontend/tests/portrayal/olPresentation.test.ts`（replace 策略不走原生 WebGL 快速路径；要素 `maxLabels` 覆盖不被预算粗筛误拒）、`frontend/tests/cesium/exportLayerGeoJson.test.ts`（跨引擎 GeoJSON 保真 id/剔除元信息，默认行为不变）。

### 2. 版本归并为 V3.7.37

- `README.md`：项目简介、版本演进表首行（保留 V3.7.37 / V3.7.36 / V3.7.35 共 3 行）、页脚三处统一 V3.7.37（2026-12-15）；首行摘要覆盖全部暂存主题。
- `Docs/Guide/CHANGELOG.md`：删除 V3.7.38–V3.7.40 独立条目，将过程 V3.7.37–V3.7.40 与未入日志的暂存改动合并为单一 `V3.7.37 (2026-12-15)` 正式条目，附「版本归并说明」（HEAD 为 V3.7.36，过程日志保留原名作追溯），并链接 4 份过程日志与本审查日志。

### 3. 文档与文件树同步

- `Docs/Guide/project-structure.md`：登记本审查日志，更新 2026-12-15 日志目录摘要。
- `Docs/Guide/frontend-structure.md`：补充 `useManagedLayerStyle.ts` / `cesiumLabelLayout.ts` / `cesiumLayerSerialization.ts` / `useGisDropZone.ts` / `useMapContainerActions.ts` / `useHomeTocAndAttributeActions.ts` / `GeorefStudio.ts` 等条目注释，并补充本批新增测试说明。
- `Docs/Architecture/unified-portrayal.md`：更新 OL WebGL 行（≥1000 要素阈值、原生样式转 GPU 字段、内部 `portrayal_*` 隔离、复杂符号回退 Canvas）、标签图层级兜底与 Cesium 关闭态省略/视口预算语义、3D→2D 保真投递说明。
- `Docs/Architecture/ol-cesium-dual-engine.md`：补充 TOC 双向跨引擎导入/拖拽入口与统一覆盖层。
- `Docs/TODO/bugfix-optimization-plan.md`：登记 HEAD 存量 `cloudRenderBudget` 断言不一致（只记录不越权修复）。

## 修改原因

- 版本口径必须单一：上一批暂存区已按同一规则归并过（V3.7.36），本批继续沿用「一次提交只对应一个正式修订号」。
- 暂存区包含 4 轮性能/标注迭代与 4 项跨模块体验改动，文档需覆盖全部用户可见变化，不能只留过程编号。
- WebGL 属性改名与跨引擎投递引入的边界问题会直接影响标注正确性、样式保真与属性表清洁度，属于必须在提交前修复的回归风险。

## 影响范围

- 版本与文档：README、CHANGELOG、project/frontend 结构树、unified-portrayal / ol-cesium-dual-engine 架构文档、TODO。
- 前端样式与标注：OL 表达解析、WebGL 属性解析、OL 能力字段、属性查询、KML 导出、Cesium 标签布局。
- 跨引擎导入：OL/ Cesium 导出、TOC 菜单与拖拽、GeoJSON 序列化、文件句柄校验。
- 加载与坐标回注：统一 loading 进度格式、坐标回注上传/下载进度、`VITE_UPLOAD_REQUEST_TIMEOUT_MS` 配置登记。
- 未触及后端运行逻辑、数据库、依赖版本与 Git 索引。

## 解决方案

1. 逐文件阅读 `git diff --cached`（79 文件）与 4 份过程日志，按「配置 → 标注/WebGL → 跨引擎 → 加载/回注 → 文档」分组核对数据流。
2. 对每个疑点先构造最小复现（单测或代码路径推演），确认后再做最小范围修复；新增 3 组回归断言锁定关键修复。
3. 版本归并严格按 SSOT：README 三处 + CHANGELOG 首条一致，过程日志不改写正文。
4. 运行全部静态门禁与测试；对 HEAD 存量失败单独记录，不混入本次修复。

## 性能指标

未实测。本次审查修复仅纠正正确性与边界行为，未引入新的性能回归路径；暂存区原性能数据见 4 份过程日志（大 KML 解析 918–953ms → 466–468ms、属性快照构建 199–238ms → 85ms、4207 面 WebGL GPU 帧 0.4–1ms 等）。

## 测试方案

### Agent 已执行

- `npm run typecheck`（`vue-tsc --noEmit`）：通过。
- 定向回归：`npx vitest run tests/georef/georefRestoreTimeout.test.ts tests/portrayal/labelTextFallback.test.ts tests/portrayal/olPresentation.test.ts tests/layer-tree/crossEngineImportMenu.test.ts tests/portrayal/olLayerNameLabels.test.ts tests/portrayal/cesiumLayerNameLabels.test.ts tests/cesium/exportLayerGeoJson.test.ts`：7 文件 66 测试通过。
- 全量 `npx vitest run`：89 文件通过 / 1 文件失败（697/698 测试通过）；唯一失败为 HEAD 存量 `tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 期望 0.28 实际 0.20，与暂存区无关。
- 门禁：`CheckStructureTree.py` ✅、`CheckConfigRegistry.py` ✅（catalog 173 key）、`CheckVersionConsistency.py` ✅（V3.7.37）、`CheckDocumentation.py` ✅、`CheckDomainDeps.py` ✅、`CheckUiConventions.py` ✅、`CheckVueParadigm.py` ✅；`npx eslint src` 0 error / 0 warning；`git diff --check` 无空白问题。
- 平台红线自查：本次未改后端/部署面，仍执行 §11.2 扫描；`deploy/.env` 基线未被破坏，代码扫描命中仅 `maxRayDistance`（体积云 raymarch 参数，§11.2 已列明假阳性）。

### 待用户实机验证

1. 导入 `2026大疆限飞区.kml`（4207 面）：确认默认无标注、切换标注后视口内正常显示且不超过预算；悬停/选中只刷新单要素；改样式（replace/模板/覆盖）后颜色与统一解析一致。
2. 3D→2D：TOC 右键「导入到 2D」与拖拽三维矢量/GeoTIFF 到二维地图，确认样式、要素 ID、属性表列干净（无 `portrayal_*`/导出元信息）；反向 2D→3D 含 GeoTIFF 原始文件与 URL 下载进度/取消。
3. 坐标回注：大图慢上行下不再 20s 超时，上传/下载阶段进度文本与进度条正确；无 Content-Length 时下载阶段进度条不卡 100%。
4. 体积云资源加载遮罩：显示 `已下载 / 总量 (百分比)`、文件名说明与取消按钮，取消后回退云开关。
5. 双引擎拖拽覆盖层视觉与 `prefers-reduced-motion` 表现。

## 变更文件清单

本次审查在工作区新增/修改（均未 `git add`，与暂存区既有改动叠加）：

- `backend/config/catalog.py` — 登记 `VITE_UPLOAD_REQUEST_TIMEOUT_MS`。
- `frontend/src/domains/common/portrayal/resolve.ts` — 自动标注字段排除 `portrayal_*`。
- `frontend/src/domains/ol/services/portrayal/olPresentationBinding.ts` — 能力字段排除内部属性。
- `frontend/src/domains/common/layer-tree/actions/styledKmlExport.ts` — KML ExtendedData 排除内部属性。
- `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts` — 查询属性排除内部键。
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts` — 快速路径策略守卫、标注预算粗筛守卫、labelField 判据与内部键跳过。
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts` — 动态 position 不缓存锚点。
- `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` — TOC 拖放接受条件与 drop 一致。
- `frontend/src/domains/ol/composables/useMapContainerActions.ts` — `transferFile` Blob 校验。
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` — 原始文件 Blob 校验与文件名兜底。
- `frontend/src/domains/common/data-import/fetchFileWithProgress.ts` — 读流异常/取消释放 reader。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts` — 下载阶段进度条重置。
- `frontend/src/domains/cesium/utils/cesiumLayerSerialization.ts` — GeoJSON 导出保真选项。
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` — `exportTo2D` 使用保真选项。
- `frontend/tests/portrayal/labelTextFallback.test.ts` — 新增内部属性不参与标注回归。
- `frontend/tests/portrayal/olPresentation.test.ts` — 新增 replace 快速路径与 maxLabels 覆盖回归。
- `frontend/tests/cesium/exportLayerGeoJson.test.ts` — 新增跨引擎 GeoJSON 保真回归。
- `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/project-structure.md` / `Docs/Guide/frontend-structure.md` / `Docs/Architecture/unified-portrayal.md` / `Docs/Architecture/ol-cesium-dual-engine.md` / `Docs/TODO/bugfix-optimization-plan.md` — 版本归并、文档与文件树同步。
- `Docs/LLM_record/26-12/2026-12-15/2026-12-15-v3737-staged-review-and-consolidation.md` — 本审查日志（未跟踪）。

暂存区既有 79 个文件的改动与实施细节见四份过程日志：
[标注兜底](../26-12/2026-12-15/2026-12-15-fix-toc-label-layer-name-fallback.md) ·
[大 KML 标注性能](../26-12/2026-12-15/2026-12-15-fix-large-kml-label-performance.md) ·
[KML 导入/视口性能](../26-12/2026-12-15/2026-12-15-optimize-kml-import-and-viewport-labels.md) ·
[GPU WebGL 渲染](../26-12/2026-12-15/2026-12-15-gpu-webgl-large-vector-rendering.md)。

## 遗留与风险

- **HEAD 存量测试失败**：`frontend/tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言（0.28）与 `cloudQualityPresets.ts`（0.20）不一致，非暂存区引入；已登记 TODO，需云画质负责人确认以哪一侧为准。
- **实机未验收**：沙盒未运行浏览器，WebGL GPU 帧率、标注切换观感、跨引擎拖拽/样式往返、坐标回注真实慢网表现与覆盖层视觉需用户按上述清单实机验证。
- **跨引擎样式边界**：3D→2D 已保留来源 Feature id 与纯业务属性，但跨引擎坐标系/高度语义（Cesium 椭球高程 → OL 平面）仍不做几何级转换；复杂符号仍按各自引擎能力降级。
- **大图层项目快照 sidecar**：≥1000 要素 KML 导入时跳过逐要素 eager 提取 `_sourcePresentation`，序列化快照已裁剪 `_` 字段；`presentation.sourceStyles` 依赖后续视口/导出按需回填，项目快照对超大图层的逐要素来源样式可能不完整（过程日志已列为已知取舍）。
- 本审查未执行任何 Git 写操作，未触碰暂存区；工作区改动与暂存区叠加状态由用户自行 `git diff` 复核后决定是否 `git add`。
