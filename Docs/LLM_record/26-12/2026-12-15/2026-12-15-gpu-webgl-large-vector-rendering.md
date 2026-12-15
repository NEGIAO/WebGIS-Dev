# 大数据矢量 GPU 渲染通道（OL WebGL）与 GLSL 属性名修复

- 日期：2026-12-15
- 版本：V3.7.40
- 级别：L2

## 背景

用户反馈共享样例（尤其 `2026大疆限飞区.kml` 4207 面）在 OL 导入/开启标注时仍卡顿，并提出应把图形渲染交给 GPU 而不是 CPU。排查发现：

1. 现有 `ol/layer/WebGLVectorLayer` 通道阈值 5000 且被 `sourcePolicy === 'preserve'` 的 KML 一律排除，实际从未触发；`compileOlWebGLStyle()` 读取的 `_portrayalFill` 等属性名会让 OL 生成 `a_prop__portrayalFill` —— GLSL 保留双下划线导致 shader 编译失败，这条通道本身不可用。
2. 导入备份循环对每个 KML 要素都 eager 调用 `extractOlSourcePresentation` 并写入 `presentation.sourceStyles`，4207 要素重复构造 sidecar。
3. `applyManagedLayerStyle` 每次（含 TOC 切换标注）都会全量重跑 WebGL 属性循环/重建 Canvas 几何样式函数。

## 改动

- `olPresentationCompiler.ts`
  - 新增 `nativeOlStylesToSymbol(styles, geometryType?)`：把原生 OL Style（KML PolyStyle/LineStyle 等）转中立符号字段；非点要素忽略 KML 默认图钉 Icon；点图标/虚线/多描边/图案返回 null 交由 Canvas 完整表达。
  - `compileOlWebGLStyle()` 属性改为 `portrayal_Fill/Stroke/Width/Radius/PointFill`，避免 GLSL 双下划线保留标识符（原通道 shader 编译必失败）。
- `useCreateManagedVectorLayer.ts`
  - GPU 阈值降至 1000 要素；备份循环内一次完成原生样式转换并记录 `_nativeWebGLStyles`，`preserve` 来源可进入 WebGL（排除 drawRank / 图标 / 虚线 / 多描边 / 复杂符号）。
  - 大图层（≥1000 要素）不再 eager 提取 `_sourcePresentation` 与构建 `presentation.sourceStyles`，避免导入阻塞（sidecar 在要素首次进入视口编译时按需提取）。
- `useManagedLayerStyle.ts`
  - WebGL 属性解析新增 preserve 原生样式快速路径；批量更新后显式 `source.changed()` 触发指令重建；按文档指纹跳过标注开关等无关变更的重复全量遍历；`setFeatureState` 支持仅刷新单个要素属性。
  - 同一呈现对象缓存已规范化文档，减少重复 `createStyleDocument` 克隆。
- `olPresentationBinding.ts`：`setFeatureState` 传递受影响要素给 apply，支持局部刷新。
- `useManagedFeatureSerialization.ts`：内部 `portrayal_*` 属性不进属性表/导出。
- 测试：`tests/portrayal/olPresentation.test.ts` 新增原生样式转换、回退语义与 GLSL 安全属性名断言；既有 WebGL 属性刷新断言改用新属性名。

## 实测（本地 Chrome dev 页面，2026大疆限飞区.kml，4207 面）

- 原生样式转 WebGL 字段：3ms（全部支持，0 回退）。
- WebGL 图层属性填充 apply：9–13ms；GPU 帧渲染 `renderSync` 约 0.4–1ms（同数据 Canvas 约 6ms/帧）。
- 开启标注（500 预算）：apply 0.4–2ms，逐要素样式函数遍历 4207 项约 21ms，帧 1.4–4.6ms；不再重编译几何样式。
- 截图确认面填充/描边颜色与 KML 一致（含半透明填充）。

## 验证

- `npm run typecheck`：通过。
- `npx vitest run tests/portrayal tests/ol`：22 文件、185 测试通过。
- `CheckStructureTree.py`、`CheckConfigRegistry.py`：通过。

## 已知边界与后续

- 需验证 WebGL 实际运行环境（软件渲染/旧浏览器）可用性；不可用时需回退 Canvas（后续可在创建期探测 WebGL 上下文）。
- 大图层跳过 `sourceStyles` 预构建后，超大 KML 的项目导出/样式 KML 往返对未渲染要素可能缺少 per-feature sidecar，后续可在导出时按需补提取或在 Worker 中构建。
- WebGPU 说明：当前技术栈（OL 10.11 / Cesium WebGL2）无内置稳定 WebGPU 矢量渲染器，且瓶颈在 CPU 解析/标注；WebGL2 对 4k 要素足够。后续百万级要素或 GPU 计算（裁剪/避让/聚合）可加 WebGPU compute 通道并保留 WebGL 回退。
