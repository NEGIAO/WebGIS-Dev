# 大数据导入进度与性能治理

日期与时间：2026-12-14 18:23（Asia/Shanghai）。任务等级：L3。版本以根 README 为准。

## 问题分析

远程大 GLB 与其它导入缺少覆盖获取到真实注册的连续反馈；公共契约不含进度、UI loading 无所有权、多文件无界解析和栅格整幅预解码加剧卡顿。详见[实施方案](../../../TODO/2026-12-14-large-data-import-pipeline-plan.md)。

## 修改原因与方案

用户明确要求统一修复双引擎各类型数据的历史问题，重点性能。选用公共进度契约、可取消流式获取、有界调度、分块处理和栅格预算，继续复用现有注册/TOC/补偿边界。实施前已记录方案。

方案比较：只加 GLB 遮罩无法覆盖其他入口，SDK 内部没有统一可量测百分比；因此在公共契约增加当前阶段真实计数，无法量测时显示不定进度。原始 registry/TOC 保持事实来源，不新增任务图层。用户最终要求禁止 computer-use/浏览器控制，之后全部使用代码测试/debug；UI 最终沿用截图 1 的绿色圆环、上传图标、深色半透明切角文字区和两侧绿线，在同一文字区融合进度/阶段/取消，拖拽预览保持原样。

```mermaid
flowchart TD
    E[上传 / 拖拽 / 共享 / 样例 / URL] --> Q[公共队列 / 场景代次独占]
    Q --> F[流式获取 / 可取消字节计数]
    F --> P[Worker / 逐项 / 分批 / 分窗]
    P --> R[原引擎registry / TOC ack / commit]
    F --> S[脱敏进度摘要 / 节流]
    P --> S
    R --> S
    S --> U[原居中HUD与TOC]
    Q --> I[等待输入 / 保留场景锁 / 归还全局名额]
    I --> Q
```

## 修改内容与影响范围

1. 公共契约加入 `reportProgress`、`yieldToMain`、queued 阶段、前后台活动、启动时间和可选停滞 deadline。高频事件约 80 ms 聚合，换阶段清空旧百分比，终态/阶段即时发布。活动项不被历史挤出 TOC，已结束回调不再改进度。
2. 全局最多两项重处理、同场景代次独占、最多 32 项排队。排队/等待输入暂停 deadline，等待输入归还全局名额并保留场景锁；取消立即结算，但不可中断原生工作退出前不启动同场景新重任务。补齐子事务原生工作追踪，修复批次超时重复计数。
3. 单次流式 Fetch 支持真实字节计数/HTTP 检查/中止 reader，已知长度 ≤64 MiB 单缓冲接收。共享资源获取也属于同任务。GLB 的实例 Resource 保留真实 URL/派生资源基址，坐标读取只取头和 JSON chunk；真实 ready/注册后才成功。
4. 大 JSON 在 Worker 内从 Blob 读取/解析，取消立即 terminate，完成释放；OL 直接/目录/归档 GeoJSON、Cesium GeoJSON/CZML/GLB 元数据复用同工具。已解析对象不 stringify/parse 往返。
5. GIS 逐项消费，取消与分配失败补齐归档 Blob 回收，注册后清掉 parser packet 引用。OL 每 256 要素转换/重投影后让步并检查取消；Cesium 同批逐项处理，避免并发实体/GPU 准备峰值。
6. OL 地参 TIFF 统计最多 16 个 64×64 读窗，估计范围不裁掉有效极值。OL 非地参/Cesium 共用分窗预览预算，最长边4096/最多2048²像素；非地参图空间范围仍取原尺寸，像元查询单窗读原始值。多光谱只读取显示 RGB 与需要的 alpha，元数据保留原始波段数。
7. 移除武汉失效端点/广西大学大型模型样例链接，两个菜单改用已存在 public 的无人机与人物模型，保留旧事件兼容。菜单不再跟随狭窄按钮宽度，复用锚定/视口避让/外点与 Esc 关闭，触屏目标≥40px。

影响范围仅前端导入/反馈/样例和文档，未新增依赖或配置 key。保留会话开始前的渲染/贴地改动；工作区期间另有外部暂存动作，本任务未执行 Git 写操作。

## 性能指标

| 项目 | 修改前 | 修改后与证据 |
|---|---|---|
| 同批解析/模型准备 | Promise.all 无界启动 | 单批逐项；测试验证最大 native dispatch 并发为 1 |
| 进度订阅更新 | 无通用进度接口 | 1001 次字节更新测试触发订阅次数 <10；同阶段约80ms聚合 |
| GLB 坐标读取 | 整文件 arrayBuffer | 20 字节头+JSON chunk，切片读取测试验证不读 BIN |
| OL 首屏统计 | 单波段整幅 readRasters | ≤65,536 输出样本，读窗预算测试通过 |
| 静态栅格显示 | 原尺寸解码/canvas | ≤4,194,304 输出像元/最长边4096，多波段限制显示波段 |
| 轻量样例 | 失效/大型远端数据 | 既有本地无人机964,012字节、人物3,749,364字节，无新增大文件 |

真实网络历史测量：用户链接命令行 GET 返回200/59,240,540字节，27.748秒，GLB JSON chunk为1,587,240字节；稍后浏览器同URL进度显示约31.0MiB，响应内容/路径并不一致，不能把某次总量写死。用户禁用浏览器之前，观察到下载进度→模型准备→TOC base.glb与成功记录；首次 GPU 准备时 HUD 曾显示约5FPS，说明SDK内部峰值仍明显。这不是前后对照性能基准，最终两个轻量样例及最终UI只完成代码测试。未提供未经测量的帧率提升承诺。

## 测试方案

| Agent 已执行 | 结果 |
|---|---|
| `npx vitest run` | 2026-12-14 18:43 统一复核：80 文件 / 622 测试全部通过（含最终多光谱增补） |
| `npm run typecheck` / `npx eslint src/` | 2026-12-14 统一复核：零错误，ESLint 零 warning |
| `npm run build` | 原任务曾通过；2026-12-14 18:46 复核时因沙盒批量删除保护拦截 `dist/assets` 清理而未完成，非代码编译错误 |
| 结构/配置/领域/文档/版本/Vue/UI门禁 | 全通过，领域跨引擎依赖0，结构漏登记0，TODO漏索引0 |
| 平台红线扫描 | 只有云模块`maxRayDistance`命中`xray`子串的既有误报；生产危险配置匹配0 |
| whitespace | 本任务工作树diff通过；既有已暂存贴地日志3处Markdown双空格换行触发cached检查，未重写其他任务日志 |

待用户实机验证：2D拖拽预览保持图1风格→释放后同一HUD文字区切到阶段/进度；3D两个轻量样例显示/定位/透明度/移除可操作，连续取消重试无残留；窄菜单桌面/触屏视口不越界；大GeoJSON/复杂KML/SHP/多波段及不同压缩布局TIFF的真实设备内存、p95长任务/GPU帧率。用户已要求不再操作浏览器，未将最终UI和这些矩阵记为已验收。

## 变更文件清单

以下仅本次任务范围；不包含会话开始前已暂存的其他贴地/渲染优化。

- `frontend/src/domains/common/data-import/pipeline/{types,service,index,scheduler,transfer}.ts`：进度/调度/取消/期限/流式获取。
- `frontend/src/domains/common/data-import/{jsonReader,rasterPreview,importIntake,useImportActivity,useSharedResourceLoader,yieldUi}.ts`、`frontend/src/workers/jsonWorker.ts`：线程、栅格预算、入口与反馈工具。
- `frontend/src/domains/common/data-import/{useGisLoader,dataDispatcher,archiveProcessor,decompressor,decompressFile}.ts`：逐项解析、进度和取消补偿。
- `frontend/src/domains/ol/data-import/{composables/useLayerDataImport,vector/vectorImportPipeline,vector/cooperativeGeoJson,raster/rasterLayerFactory,raster/rasterStatistics,raster/nonGeorefTiffLayer}.ts`：OL分批/统计/预览与真实查询。
- `frontend/src/domains/ol/data-import/raster/rasterSamplers.ts`：原始像元采样与协作RGBA处理。
- `frontend/src/domains/cesium/composables/dataImport/{useCesiumDataImport,useCesiumDataOpsHandlers,cesiumImportResources,geoTiffUtils,rasterNoData,rasterPreview}.ts`：引擎接入、样例与预览。
- `frontend/src/domains/cesium/composables/dataImport/loaders/{gltfLoader,geojsonLoader,czmlLoader,geotiffLoader,shpLoader,kmlLoader,tilesetLoader,modelResource,utils}.ts`、`loaders/tileset/tilesetSampleLoaders.ts`：各格式阶段/取消/资源与轻样例。
- `frontend/src/app/composables/useDataImportCoordinator.ts`、`frontend/src/domains/common/shell/GlobalLoading.{ts,vue}`：统一遮罩生命周期与原HUD内阶段反馈。
- `frontend/src/domains/common/layer-tree/components/TOCUploadAndSharedSection.vue`、`composables/{useFileUpload,useSharedResources}.ts`：TOC活跃/真实进度及共享资源。
- `frontend/src/domains/cesium/components/CesiumToolPanel.{ts,vue}`、`frontend/src/locales/{core,zh-CN,en-US}/`下相关四个语言文件：菜单与中英文反馈。
- 新测试：`frontend/tests/data-import/{importProgress,importActivity,jsonReader,gisResourceBudget}.test.ts`，`frontend/tests/ol/{largeImportWork,nonGeorefRasterPreview}.test.ts`，`frontend/tests/cesium/largeImportResources.test.ts`。
- 增强测试：`frontend/tests/{ol,cesium}/importPipeline.test.ts`，`frontend/tests/raster/cesiumRasterAlpha.test.ts`。
- 文档：`README.md`、`Docs/Guide/{CHANGELOG,frontend-structure,project-structure}.md`、`Docs/Architecture/unified-data-import-pipeline.md`、`Docs/TODO/{README,bugfix-optimization-plan,2026-12-14-large-data-import-pipeline-plan}.md`和本日志。

## 遗留与风险

SDK内部实体构建、KML DOM/SHP/CSV解析、单超复杂几何及GPU上传仍含不可抢占段；压缩TIFF按strip/tile解码，窗口/输出预算不等于严格网络/堆内存字节上限。归档展开、最终源对象/场景本身仍需驻留内存。未知长度/大于64MiB下载合并可能同时持有块与最终buffer。源坐标快照的现有按要素估算预算不是精确堆内存计量。没有自动将模型转换为3DTiles/COG，不能承诺任意规模绝不卡顿；已在滚动TODO中登记实机矩阵和后续专项边界。

方案状态保留“实施中”仅因最终视觉/设备验收尚未执行，代码主线与自动检查已落实。Mermaid 与接口可在[现行架构](../../../Architecture/unified-data-import-pipeline.md)直接审查。
