# 外部数据导入统一 Pipeline：调研、实施与验证

- 日期与时间：2026-12-14 13:16（Asia/Shanghai）。
- 任务等级：L3；先完成方案和独立复审，用户随后明确授权“按照这个方案执行落实下去，不用等我的批准了”。
- 本次版本：V3.7.36。开始时为 V3.7.34，期间另一会话发布 V3.7.35，收尾按版本 SSOT 顺延，不覆盖既有标注默认关闭改动。
- 方案：[统一导入调研方案](../../../TODO/2026-12-14-unified-data-import-pipeline-plan.md)。
- 现行架构及 Mermaid：[统一导入 Pipeline](../../../Architecture/unified-data-import-pipeline.md)。

## 问题分析

核心症状：点击 Cesium city 样例后请求 404，用户没有收到失败提示。事件链为样例按钮 → `useCesiumDataOpsHandlers` → `useCesiumDataImport` 的样例直通方法 → `Cesium3DTileset.fromUrl`；失败发生在入 `loadedDataSources` 之前，handler 的空 catch 误认为“内部已提示”，实际 loader 只有成功提示。

同时确认请求路由根因：Vite 的普通代理键 `/tiles` 采用 startsWith，误匹配 `/tileset` 并转发到 FastAPI。本机根文件存在；修改前只读请求得到 `404 / Server: uvicorn / {"detail":"Not Found"}`，不能归因为样例文件不存在。

跨域审计还发现：OL 未就绪/失败吞错均返回 undefined、解析 packet 数被称为 imported 数、空 ID 可能计成功、建筑抓取 emit 后提前报导入成功、在线服务元数据注册不等于 provider 初始化、归档 Blob 在失败或后续导入时可能错误回收，以及 GLB Entity 创建不等于模型真正 ready。

## 修改内容

1. 修正开发代理为完整路径段匹配，保留请求原样透传；新增回归保证 `/tiles`、子路径、查询和百分号编码可用，而 `/tileset` 不进后端。
2. 新增引擎无关任务服务：统一结果、逐项状态、结构化错误、反馈责任、资源作用域、取消/期限、输入续传、场景代次检查及有界摘要。SDK 及源文件不进入公共状态。
3. OL/Cesium 实际入口接入统一任务并返回真实注册引用。数据准备即登记补偿，提交前失败只回收当前项；TOC 管理确认成功后同步 commit 转交所有权。提交后相机失败保留图层并作为 warning。
4. 共享获取与注册属于同一任务；文件/归档/JSON/CRS 准备按项收错，保留其它可导入项。parser 计数改 prepared；建筑/Georef 不再依赖 emit 或吞错方法推断成功。
5. 在线服务先 stage 新 source/provider，再交换场景与元数据/查询/持久化；失败保留旧图层，成功后释放旧句柄；共享 URL 修订号隔离跨引擎竞争。
6. GLB/GLTF 使用官方 `Model.fromGltfAsync` 和公开 ready/error，真实就绪后才成功。坐标输入按 task/item/request 寻址，失败保留坐标/Blob/弹窗再请求，Primitive 显隐、透明度、高程、定位、重定位继续接通。
7. 图层瓦片/provider 错误按 scene/engine/owner 聚合健康告警，删除注销；TOC 原上传区显示最近任务、取消、诊断与健康状态。没有新建独立大型任务中心。
8. Blob 资源分配即登记；归档 URL 从 parser 缓存显式 take 后交 layer lease，多图层最后一个 owner 删除才回收，连续导入不撤销旧图层仍使用的 URL。
9. ESLint 新增入口约束：禁止 app/组件直调原生外部 loader、动态绕过、直接赋值或 push loadedDataSources。只限制入口，保留合法引擎驱动和内部成品注册。
10. 同步方案状态、现行架构、开发约定、索引、结构树、版本和日志；保留会话开始时已有的 staged/unstaged 工作，不执行 Git 写操作。

## 修改原因与方案选型

逐入口加 catch 仍依赖开发者记忆，全局异常处理捕不到已吞错误，请求拦截器也覆盖不了 SDK、解析和注册阶段。选择“公共编排 + 引擎端口 + 现有图层 owner”，类比统一符号系统的窄端口/结果/代次/事务，复用现有 TOC 与操作协议，避免复制图层事实来源。

独立复审补齐了五个关键边界：多个坐标等待请求的寻址、提交与取消的线性化分界、GLB 真实就绪、在线源替换的句柄/查询/持久化补偿，以及从迁移初期启用防旁路门禁。后续交叉复审又修补立即取消微任务、重复 item ID、原始错误脱敏、跨场景健康键、归档资源连续导入和旧项目 codec 兼容。

## 影响范围

前端外部数据导入、双引擎注册、在线服务、TOC 反馈、模型加载、Agent/项目恢复兼容、开发代理及架构门禁。未新增依赖、未修改配置 key、后端或部署规则；TypeScript 的 `allowImportingTsExtensions` 配合 noEmit 允许 Vite/ESLint 配置显式导入 TS helper，消除 native config loader 扩展名提示。

场景对象继续由 OL managed registry、Cesium loadedDataSources/cesiumLayers 及 remoteServices 管理。绘制/测量等内部成品不被当成外部下载任务强行重写。

## 性能指标

未实测 GPU/帧率或大文件内存。任务摘要上限 60、TOC 展示最近 8 条，健康错误每 owner/revision 首次提示后聚合；归档 URL 按引用释放。取消不保证中断底层 CPU/SDK，但会阻止迟到提交；OL 保持原共享 CRS 的串行边界。

## 测试方案与实际结果

| Agent 已执行 | 待实机验收 |
|---|---|
| `npm test`：**64 文件、536 测试全部通过**，含新公共核心、反馈/健康、intake、入口约束、开发代理、OL/Cesium 和远程服务契约；这是整个当前工作区的结果，包含原有/其它会话回归 | 点击 city/其它样例，确认显示与 TOC 显隐/透明度/定位/删除；缺失根资源只提示一次 |
| `npm run typecheck`：全量通过；`npm run build`：通过（既有 >300kB 分包提示，不为本任务顺手调整构建架构） | GLB 实际 GPU ready、错误/取消、坐标重试、重定位/高程；真实地形与模型标签 |
| 公共核心、入口和本次 OL/Cesium 逻辑定向 ESLint 通过；全量 `npx eslint src --quiet` 仅余既有 `styledKmlExport.ts:175–176` 两项 no-useless-assignment | 多数据集 ZIP/KMZ/SHP、损坏一项和有效项混合、大文件与重复导入删除内存 |
| 结构879/879、配置172key、文档后端119/119及TODO41份、域依赖0、Vue范式85组件、UI基线、版本一致性门禁通过 | WMTS/MVT必要初始化失败保持旧服务，运行期 tile/provider 错误聚合，切引擎和后台恢复 |
| `git diff --check` 通过；本地 Markdown 链接和 Mermaid 围栏检查；没有运行 Mermaid 图形渲染器 | 桌面/触屏最近导入记录、取消按钮、详情、消息，整页缩小须真机 |
| 当前 dev 服务只读 GET：根 tileset 改为200/1774字节，沿首个内容分支抽样多个子 JSON 也为200；未修改请求资源 | HTTP 200 不能替代完整数据/GPU验收，纹理/任意子树仍需实际浏览 |
| 官方浏览工具400 request_rejected，改只读HTTP获取 Vite、Cesium、OL与MDN官方资料，并核对已安装SDK源码 | 浏览器工具初始化失败 `failed to write kernel assets ... os error 3`，无法完成页面点击/截图，不宣称实机通过 |
| 红线扫描仅命中体积云 maxRayDistance/maxRayDist 的 xray 子串，逐条核对为已知误报；生产基线禁项无命中 | 无后端/部署改动，不需要发布或改凭证 |

测试中途有一次误用 Vitest 不支持的 `--runInBand`，工具报 Unknown option；改用项目标准 `npm test` 完成全量验证。早期类型/OL未就绪测试失败均修复后重跑，不以中间结果充当最终结果。

## 变更文件清单

下列为本任务代码/文档清单。部分文件原已含其它会话暂存修改，仅在既有内容上添加导入接缝；结构树同时登记本轮实际已存在的 appVersion、billboardReuseFix 和两引擎图层名标签文件，没有修改这些实现。

```text
README.md
Docs/Architecture/multi-format-data-import.md
Docs/Architecture/unified-data-import-pipeline.md
Docs/Guide/CHANGELOG.md
Docs/Guide/dev-conventions.md
Docs/Guide/frontend-structure.md
Docs/Guide/project-structure.md
Docs/TODO/README.md
Docs/TODO/bugfix-optimization-plan.md
Docs/TODO/2026-12-14-unified-data-import-pipeline-plan.md
Docs/LLM_record/26-12/2026-12-14/2026-12-14-unified-data-import-pipeline.md
frontend/eslint.config.js
frontend/tsconfig.json
frontend/vite.config.ts
frontend/scripts/devProxyRules.ts
frontend/scripts/importPipelineRule.ts
frontend/src/app/HomeView.ts
frontend/src/app/composables/useDataImportCoordinator.ts
frontend/src/app/composables/useHomePanels.ts
frontend/src/app/composables/useHomeTocAndAttributeActions.ts
frontend/src/domains/common/data-import/importIntake.ts
frontend/src/domains/common/data-import/useImportActivity.ts
frontend/src/domains/common/data-import/pipeline/types.ts
frontend/src/domains/common/data-import/pipeline/index.ts
frontend/src/domains/common/data-import/pipeline/service.ts
frontend/src/domains/common/data-import/pipeline/errors.ts
frontend/src/domains/common/data-import/pipeline/feedback.ts
frontend/src/domains/common/data-import/pipeline/resourceScope.ts
frontend/src/domains/common/data-import/pipeline/layerHealth.ts
frontend/src/domains/common/data-import/archiveProcessor.ts
frontend/src/domains/common/data-import/dataDispatcher.ts
frontend/src/domains/common/data-import/decompressor.ts
frontend/src/domains/common/data-import/parsers/shpParser.ts
frontend/src/domains/common/data-import/useGisLoader.ts
frontend/src/domains/common/data-import/useKmzLoader.ts
frontend/src/domains/common/data-import/useSharedResourceLoader.ts
frontend/src/domains/common/data-import/components/BuildingFetchPanel.ts
frontend/src/domains/common/layer-tree/composables/useSharedResources.ts
frontend/src/domains/common/layer-tree/components/TOCUploadAndSharedSection.ts
frontend/src/domains/common/layer-tree/components/TOCUploadAndSharedSection.vue
frontend/src/domains/common/basemap/remoteServiceImport.ts
frontend/src/domains/common/basemap/remoteServices.ts
frontend/src/domains/ol/components/MapContainer.ts
frontend/src/domains/ol/data-import/importTransaction.ts
frontend/src/domains/ol/data-import/composables/useLayerDataImport.ts
frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts
frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts
frontend/src/domains/ol/data-import/vector/vectorImportPipeline.ts
frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts
frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts
frontend/src/domains/ol/layer/composables/useUserLayerActions.ts
frontend/src/domains/ol/layer/composables/useUserLayerApiFacade.ts
frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts
frontend/src/domains/ol/services/olRemoteServiceAdapter.ts
frontend/src/domains/cesium/components/CesiumContainer.vue
frontend/src/domains/cesium/composables/dataImport/cesiumImportResources.ts
frontend/src/domains/cesium/composables/dataImport/cesiumImportHealth.ts
frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts
frontend/src/domains/cesium/composables/dataImport/useCesiumDataOpsHandlers.ts
frontend/src/domains/cesium/composables/dataImport/dataSourceLifecycle.ts
frontend/src/domains/cesium/composables/dataImport/gltfReposition.ts
frontend/src/domains/cesium/composables/dataImport/dataSourceOps.ts
frontend/src/domains/cesium/composables/dataImport/loaders/czmlLoader.ts
frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts
frontend/src/domains/cesium/composables/dataImport/loaders/gltfLoader.ts
frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts
frontend/src/domains/cesium/composables/dataImport/loaders/shpLoader.ts
frontend/src/domains/cesium/composables/dataImport/loaders/tilesetLoader.ts
frontend/src/domains/cesium/composables/dataImport/loaders/utils.ts
frontend/src/domains/cesium/composables/layers/customIonLayer.ts
frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts
frontend/src/domains/cesium/composables/layers/useCesiumLayers.ts
frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts
frontend/src/domains/cesium/services/cesiumRemoteServiceAdapter.ts
frontend/src/domains/cesium/services/portrayal/cesiumProjectCodec.ts
frontend/src/domains/cesium/stores/cesiumLayers.ts
frontend/src/locales/en-US/ui.ts
frontend/src/locales/zh-CN/ui.ts
frontend/tests/config/devProxyRules.test.ts
frontend/tests/data-import/importPipeline.test.ts
frontend/tests/data-import/importFeedbackAndHealth.test.ts
frontend/tests/data-import/gisIntake.test.ts
frontend/tests/data-import/entryGuard.test.ts
frontend/tests/cesium/importPipeline.test.ts
frontend/tests/ol/importPipeline.test.ts
frontend/tests/ogc/remoteImportPipeline.test.ts
```

## 遗留与风险

- P0–P4 主线代码与自动契约已完成，方案状态保留实施中以追踪 WebGL、大文件和触屏实机验收；不是待用户批准状态。
- 全量 lint 两处既有 KML 导出错误已写入滚动规划，本次没有扩大为导出重构。
- 新 GLTF 使用 Primitive，有公开异步反馈且自动契约覆盖操作，但贴地、材质、标签和各类真实模型仍需 GPU 验收。模型/流式影像无法无源恢复为矢量，codec 返回明确不可用而不是伪造 GeoJSON。
- 后续瓦片错误事件未必提供 HTTP 码；未知网络失败不臆断 CORS。隐藏图层只确认初始化和可管理，不等待视口请求所有数据。
- 既有部署大包提示仍在；没有提供未经测量的性能结论。浏览器工具故障已明示，无额外批准需求。
- 未执行 commit/push/stash/reset/切分支，无新增依赖或配置 key，无向他人发消息。

## DoD 与交接

已完成代码、类型、自动测试、构建、日志、索引、结构树、版本及必要门禁；Mermaid 为已落地关系，可审查。真实实机清单和全量 lint 既有缺口如上，不标为完成。

- 结论：统一导入失败兜底与资源/注册生命周期已落地，原开发样例路由恢复 HTTP 200。
- 下一步：按专项方案验收 city/GLB/远程服务及触屏，并处理出现的实际运行差异；无需再次授权本任务范围内修复。
- 建议提交信息（仅建议，没有执行）：

```text
V3.7.36

summary:
统一外部数据导入生命周期与双引擎失败反馈

1、- 修复 /tiles 代理误匹配 /tileset
2、- 统一任务、提交回执、失败补偿、模型就绪与图层健康
3、- 接入TOC导入记录并补契约测试和架构门禁
```
