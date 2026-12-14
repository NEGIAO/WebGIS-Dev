# V3.7.34 暂存区审查、修复与版本归并

## 日期与时间

- 2026-12-14 13:28（Asia/Shanghai），收尾复核 14:54。
- 任务等级：L2；审查既有暂存变更并修复缺陷，不新增架构迁移或依赖。
- 用户授权：审查暂存区、修复潜在 Bug、同步文档和文件树，统一交付 V3.7.34；禁止 Git 写操作，修复仅留在工作区。
- 按 Force_command §0，以用户本次明确要求覆盖 §5 的逐任务版本递增；过程日志保留原内部编号与正文，正式历史统一到 V3.7.34。

## 问题分析（实施前）

### 核心症状 → 根本原因 → 受影响模块

1. README / CHANGELOG 分散为 V3.7.34–V3.7.38，同批变更缺少统一发布入口；原因是多轮开发分别递增。影响正式版本记录、构建版本和交接导航。
2. 新增 `config/appVersion.ts` 硬编码版本，绕过 Vite 从 README 注入的 `__APP_VERSION__`，后续发布会漂移；Worker 响应直接写 `appVersion`，又绕过新加的版本比较，旧值或非法值可覆盖本地基线。影响落地页页脚与版本缓存。
3. 暂存改动共 161 个文件，包含统一导入事务、取消/超时补偿、双引擎会话保留、真实地形与样式重放、图层名称标注回退、预览图精简；这些跨模块链路需要独立核对失败和竞争分支。

### 候选方案与选择

- 仅改版本文案：无法消除运行时版本显示漂移，也无法验证导入失败后的资源状态，舍弃。
- 重新设计导入和双引擎架构：超出本次审查修复边界，舍弃。
- 选定：保留已暂存架构，按可复现缺陷修复；版本模块消费既有构建常量，所有远端/缓存版本统一校验；文档将本批记录归并为单一发布条目，保留过程追溯。

### 终审新增问题分析（代码修复前）

1. **WMTS 取消后同地址重试可能永久等待**：OL 远程服务 adapter 把 GetCapabilities 的进行中 Promise 按 URL 放入模块缓存，`fetchWmtsDoc` 未接收导入任务的 `AbortSignal`。取消只让公共 Pipeline 返回终态，底层请求与缓存 Promise 仍挂起；后续相同 URL 复用该 Promise。影响 OL WMTS 导入、取消与重试。
2. **WMS 元数据不可用时假报成功**：`ensureWmsServiceInfo` 在网络、CORS 或 Capabilities 解析失败时返回 `null`；`loadCustomMapInternal` 的 WMS 分支跳过注册，但白名单仍将 `kind === 'wms'` 当成功返回。影响自定义 WMS 切换反馈与旧图层保留判定。
3. **隐藏 Cesium 场景继续导入**：容器通过 `v-show` 保留实例，导入请求只以 composable 卸载作为 current 条件；切换回 2D 不会卸载 Cesium，因此未提交加载仍可等待并最终写入隐藏场景。影响引擎切换期间的取消语义、GLB 就绪等待与导入遮罩。

候选方案：只在 UI 层提示超时不能清理 WMTS 请求缓存；共享同一个可取消 Promise 会让一个调用者的取消影响其它并发调用。选定方案是缓存已成功解析的 WMTS 文档、每个导入独立携带 signal 拉取，失败或取消不写缓存；WMS 元数据为空时在任何服务切换之前抛出结构化错误，交由 Pipeline 显示失败并保留现有服务。引擎隐藏时注销 Cesium ImportPort，使其自动中止当前任务且不再被公共入口选中；恢复显示时重新注册。

### 审查关系图（交付时供用户审查）

```mermaid
flowchart LR
    README[根 README 版本 SSOT] --> Vite[Vite 构建注入 __APP_VERSION__]
    Vite --> Version[appVersion 构建基线]
    Worker[Worker / 远端 README / 本地缓存] --> Guard[版本解析与比较]
    Version --> Guard
    Guard --> Landing[落地页版本与缓存]
    UI[文件 / URL / 样例 / 共享导入] --> Intake[公共 Import Intake]
    Intake --> Pipeline[任务 / 超时 / 取消 / 资源补偿]
    Pipeline --> OL[OL 事务与 TOC 注册]
    Pipeline --> Cesium[Cesium 资源与 TOC 注册]
    Home[Home 引擎切换] --> OL
    Home --> Cesium
```

实施前版本路径是「硬编码 + Worker 直写」；修复后复用已有 README → Vite 链路，所有来源经同一校验。其余导入/双引擎关系保持既有架构，仅修审查证实的缺陷。

## 修改内容

### 本次修复（审查证实项）

1. **版本 SSOT 收口**（`frontend/src/config/appVersion.ts`）：删除手写 `LOCAL_APP_VERSION = 'V3.7.34'`，改为消费构建期 `__APP_VERSION__`（源自根 README），仅在该常量缺失（单元测试 / 非构建环境）时退化为 `V0.0.0`。原注释「唯一手工维护点」与新实现矛盾，一并改写。
2. **Worker 版本回退修复**（`frontend/src/app/composables/useLandingGithubAndVersion.ts`）：`fetchViaWorker` 中 `appVersion.value = data.version` 改为 `applyVersion(data.version)`，与 README / localStorage 走同一 `pickNewerVersion` 校验。此前 Worker 返回旧值或非法串可把页脚拉回上一版本。
3. **版本前缀大小写一致性**（`appVersion.ts`）：`VERSION_PATTERN` 由 `^V?` 改为 `^v?…$i`。README 解析侧本就接受 `[Vv]`，而比较侧只认大写 `V`，导致 Worker 给出小写版本时被静默丢弃。
4. **在线服务记录残留键**（`frontend/src/domains/common/basemap/remoteServices.ts`）：`commitRemoteServiceRecord` 原用纯 `Object.assign` 保留对象身份，但 `prepareRemoteServiceRecord` 在类型切换时会 `delete` 不适用字段（如 WMS → XYZ 的 `wmsSublayerStyles`），`assign` 不会移除既有键，已切换类型的记录会继续携带上一类型的样式/选择残留。改为「删旧键 + 赋值」。
5. **失效注释与死分支说明**（`frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts`）：`loadCustomMapInternal` 末段 `else` 分支注释仍写「仍走原 custom 底图通道」，但该通道已在本批删除且下方统一抛 `UNSUPPORTED_SOURCE`。仅更正注释，不改行为。

### 遗留问题收口（同日第二轮，用户要求「修复所有遗留」）

6. **`loadCustomMap` 返回契约还原**（同文件）：`loadCustomMapInternal` 的 `kind` / `detail` / `url` 在重构中被丢弃，经 `switchResult.customLoadResult` 透出给 `useMapContainerActions` 后消费方只能拿到 `success` / `message`。改用对象持有探测结果（`loaded.value`），返回时还原三元组，失败路径回退为请求 URL。
7. **在线服务补偿守卫语义澄清**（`frontend/src/domains/common/basemap/remoteServiceImport.ts`）：`published` 改名 `recordPublished` 并就地注明分界——该 defer 的窗口严格位于「场景已 `publish()`」与「`context.commit` 交出所有权」之间，此区间唯一可抛点是 `commit` 自身校验，届时记录已写入注册表必须回滚，故该守卫是必要的，不是冗余。
8. **KML 导出 lint 欠账清零**（`frontend/src/domains/common/layer-tree/actions/styledKmlExport.ts`）：`sourceKey` / `packable` 的空初值在三条分支上都被覆盖，属 `no-useless-assignment`。改为显式类型声明 + 提前返回，并移除两处 `packable!` 非空断言；导出行为不变。`npx eslint src`（含 warning）**0 error / 0 warning**。
9. **共享资源空态文案错字**（`frontend/src/locales/zh-CN/ui.ts`、`en-US/ui.ts`）：文案写 `public/ShareDate`，实际目录为 `public/ShareData`，两处已更正。
10. **新增人工验收方案**：`Docs/TODO/2026-12-14-v3734-acceptance-test-plan.md`（A–J 十组 66 条，覆盖本批全部变更功能），并登记 `Docs/TODO/README.md` 索引。

### 首轮人工验收缺陷修复（同日第三轮）

用户按验收方案实测报回 5 项缺陷，逐项定位与修复：

11. **B-1 样例失败无原因**（`tileset/tilesetSampleLoaders.ts`、`pipeline/errors.ts`）：
    - 根因一：`Cesium3DTileset.fromUrl` 对远端 403/404 抛出的错误常无可用 `message`，经归一化后退化为「导入失败，请重试或检查数据」。实测 `https://3dtiles.negiao.cc.cd/baimo/tileset.json` 返回 **403**（资源已下线/需授权）。
    - 根因二：`loadSampleBaimoTileset` 的数据在远端托管，却把 `rootJsonUrl` 写成 `./tileset/baimo/tileset.json`（本地不存在），贴地基底采样静默退化为运行时兜底。
    - 修复：新增 `loadSampleTilesetOrThrow`，失败统一抛出「样例名 + 地址 + 状态码/原因 + 处置提示」的 `ImportPipelineError`；`rootJsonUrl` 改用真实远端地址；`normalizeImportError` 的兜底串改为按可用性拼接「错误类型 / 错误码 / 资源地址」，不再一律退化成通用文案。新增 4 项回归（`tests/data-import/importErrorMessage.test.ts`）。
12. **B-2 美国摄影测量黑屏**（同文件）：`loadSampleI3sTileset` 用 `destination: tileset.boundingSphere.center` 把相机直接放到**模型中心**，视点被包在几何体内 → 相机高度掉到 11.62 m 且黑屏。改为 `viewer.flyTo(tileset, { offset: HeadingPitchRange(0, -45°, max(1, radius × 2.5)) })`，与其它样例一致；全部样例的 offset 半径补 `Math.max(1, …)` 防止退化包围球。
13. **B-3 节点名错配**（同文件）：本地 `public/tileset/city`（镇远古城）的记录名沿用了历史遗留的「腾讯建筑高度」。改为「镇远古城」，并注明命名依据。
14. **D2 高度累积漂移**（`app/composables/useHomeEngineSwitch.ts`）：尺度校正原为 `correctedH = curH × (targetG / measured)`，是乘性反馈环——`resumeView()` 后的 `curH` 只要与解析高度不完全相等，每轮都会把上一轮残差再放大一次，实测出现 714.96 / 1244.69 两值交替。修复为「先把相机置于解析高度 → 在该高度测量 → 以同一解析高度求解校正值」，使结果成为「二维视点 → 三维高度」的纯函数。
15. **C1 重复提示与重复记录**（`ol/layer/composables/useLayerControlHandlers.ts`）：同一地址的重复提交（按钮/回车、面板事件回流）各自新建了导入任务。新增按「地址 + 样式地址 + 图层名」签名的去重：进行中复用同一 Promise，1.5 s 内成功结果直接复用，失败不缓存以保证可立即重试。
16. **C5 幽灵在线服务节点**（同文件）：`createAutoTileSourceFromUrl` 只做格式识别，语法合法但主机不存在的 XYZ 模板会被判为有效服务并注册。新增提交前端点探测 `assertServiceEndpointReachable`（仅 xyz / non-standard-xyz / vector-tile；WMS/WMTS 已由 capabilities 兜底）：**只有网络层失败才拒绝**，任何 HTTP 响应与超时均放行，避免误杀层级越界或慢速服务。
17. **J5 期望修正**（验收方案）：复核确认用户导入图层与绘制成果**从未持久化**，刷新后仅恢复视图/底图与在线服务节点（`restorePersistedCustomRemoteService` 于模块加载时执行）。这是既有设计而非缺陷，验收方案 J5 的预期已改为事实描述。
18. **系统自产 GeoJSON 回导 3D 失败**（`useCesiumLayerAdapter.ts`、`cesiumLayers.ts`、`useCesiumDataImport.ts`）：
    - 现象：`HENU_超分重建后-边框.geojson`（合法 FeatureCollection，WGS84 Polygon）导入 3D 报「三维图层尚未进入可管理的 TOC」。
    - 排查：该判据由「记录可查」与「adapter 已装配」两条组成，两者被合并成同一句文案，无法区分原因；静态复核未能在正常时序下复现任一条件为假，故按**消除脆弱点 + 可诊断化**处置，而非猜测式改行为。
    - 修复：① `getRecord` 统一按 `String(id)` 比较（店内 id 恒为字符串，调用方可能持数值 id）；② 校验器拆分为两种语义化错误——adapter 未装配 → `ENGINE_NOT_READY`（可重试），记录缺失 → `REGISTER_FAILED`（带记录名、id 与店内条数）；③ `registrationValidator` 允许返回 Promise，`importItem` 改为 `await`，校验器可在 adapter 装配时序窗口内让出一个微任务重试一次。
    - 回归：新增 `tests/cesium/tocRegistrationContract.test.ts`（3 项：id 类型等价、adapter 生命周期、增量同步不残留幽灵节点）。

### 暂存区既有改动（本批归并内容，未改写实现）

19. 统一导入 pipeline、双引擎会话保留、真实地形重贴与样式重放、图层名标注回退、搜索命中默认标注、建筑白模不透明样式、预览图精简——详见 CHANGELOG V3.7.34 条目与各过程日志链接。
20. 版本归并：README 三处（简介行 / 版本表演进首行 / 页脚）与 CHANGELOG 首条统一为 V3.7.34；版本表由 V3.7.38/37/36 改为 V3.7.34/33/32，恒定 3 行；CHANGELOG 五个分散条目合并为单条并保留「版本归并说明」。

### 暂存区终审缺陷修复

20. **WMTS 取消后重试卡住**（`frontend/src/domains/ol/services/olRemoteServiceAdapter.ts`）：Capabilities 缓存从「进行中的 Promise」改为「成功解析文档」；staging 请求接收当前任务 signal 并设置 10 秒硬超时，因此取消/无响应请求会终止，且不会留下可被重试复用的挂起项。并发调用各自控制取消，不会因共享请求误伤其它任务。
21. **WMS 元数据失败却返回成功**（`frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts`）：`ensureWmsServiceInfo` 返回空值时，在服务注册/切换前抛出 `SERVICE_METADATA_FAILED`，公共 Pipeline 展示失败原因并保持旧地址与图层。
22. **切换到 2D 后 Cesium 导入仍在后台运行**（`frontend/src/domains/cesium/components/CesiumContainer.ts`、`useCesiumDataImport.ts`）：把实际可见态传入导入 composable；隐藏时注销场景导入端口以立即中止未提交任务，显示时重新注册；late SDK handle 仍由资源作用域回收。补 2D/3D 取消、late resource 清理、WMTS 重试与 WMS 失败回归。

## 修改原因

用户需要将多次开发形成的暂存快照整理成可审查的单次发布，并保证新增路径的失败、取消和跨引擎行为可靠。

## 影响范围

- 落地页版本与缓存；统一数据导入；双引擎会话、地形和图层表达；在线服务注册表元数据；正式版本历史与文件树。
- 不修改 `.git`、部署配置、依赖或本批之外的历史日志。

## 解决方案

1. 只读检查暂存差异和初始工作区状态，分公共导入、Cesium、OL/标签、Home/构建四条链审查。
2. 缺陷先记录根因，再改代码并补必要回归。
3. README 三处及 CHANGELOG 统一 V3.7.34，更新有关架构说明与 structure 文档。
4. 执行针对性/全量测试、类型检查、构建和项目门禁，记录实际结果及未执行的实机项。

## 性能指标

本轮不做性能优化基准；地形/GPU/真实设备性能未实测。预览图体积数据沿用原资源日志，详见本批 CHANGELOG 链接。

## 测试方案

| Agent 已执行 | 待用户实机验证 |
|---|---|
| 修复前基线 `npm test`：66 文件、542 测试通过；`npm run typecheck` 0 错误。 | 在 2D/3D 重复切换并导入数据，检查 TOC、相机、显隐/透明度/定位/移除。 |
| 修复后全量 `npm test`：**69 文件、555 项通过**（含本轮 WMTS/WMS/隐藏 Cesium 3 项回归，以及 `appVersion` 3 项、`importErrorMessage` 4 项、`tocRegistrationContract` 3 项）。 | 真实地形、GLB/3D Tiles、KML/KMZ 贴地与标注重放；取消/超时后场景无残留。 |
| `npm run typecheck`（vue-tsc --noEmit）：0 错误。 | 触屏设备交互与预览图清晰度；该 Mermaid 图及完整工作区修复差异审查。 |
| `npx eslint src`（**含 warning**）：0 error / 0 warning（KML 导出两处欠账已在本轮清零）。 | 落地页页脚版本号在「未推送 README」与「缓存已过期」两种情况下均不回退。 |
| `npm run build`：通过；Vite 报既有大 chunk 提示（rapier 4.34 MB，未在本轮拆包）。 | 浏览器实机、WebGL/GPU、大文件与触屏真机验收。 |
| 门禁：CheckStructureTree 879/879、CheckConfigRegistry 7/7（172 key）、CheckVersionConsistency V3.7.34、CheckDomainDeps 0、CheckVueParadigm 85 组件、CheckUiConventions 全项持平、CheckDocumentation 119/119 + TODO 42。 | 人工验收按 [`2026-12-14-v3734-acceptance-test-plan.md`](../../../TODO/2026-12-14-v3734-acceptance-test-plan.md) A–J 十组执行；A6 覆盖切换引擎时旧任务取消。 |
| 未执行：Mermaid 图形渲染、浏览器实机点击、WebGL/GPU 与大文件验收。 | — |

> 说明：本轮**没有**把自动化结果声称为实机通过；GPU、真实服务、大文件与移动端真机验收仍为待办。

## 变更文件清单

本轮（审查修复与归并）实际改动：

```text
README.md                                                   # 简介行 / 版本表 3 行 / 页脚统一 V3.7.34
Docs/Guide/CHANGELOG.md                                     # 五个分散条目合并为单条 V3.7.34，保留归并说明
Docs/Guide/frontend-structure.md                            # 补 appVersion.test.ts 说明
Docs/TODO/README.md                                         # 登记人工验收方案索引
Docs/TODO/2026-12-14-v3734-acceptance-test-plan.md          # 新增 A–J 十组人工验收清单
Docs/TODO/bugfix-optimization-plan.md                       # 遗留项由观察改为已收口，附修复方式
Docs/LLM_record/26-12/2026-12-14/2026-12-14-v3734-staged-review-and-consolidation.md  # 本日志补齐实施与验证
frontend/src/config/appVersion.ts                            # 消费 __APP_VERSION__；版本正则大小写一致
frontend/src/app/composables/useLandingGithubAndVersion.ts    # Worker 版本改走 applyVersion 校验
frontend/src/app/composables/useHomeEngineSwitch.ts           # 尺度校正改以解析高度为基准，消除往返漂移
frontend/src/domains/cesium/components/CesiumContainer.ts     # 透传可见态到导入管理
frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts  # 隐藏时取消并重新注册导入端口
frontend/src/domains/common/data-import/pipeline/errors.ts    # 兜底文案带出错误类型/错误码/资源地址
frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetSampleLoaders.ts  # 样例命名/失败原因/相机定位
frontend/src/domains/common/basemap/remoteServices.ts        # commitRemoteServiceRecord 清除残留键
frontend/src/domains/common/basemap/remoteServiceImport.ts   # 补偿守卫改名并写明分界语义
frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts  # 还原返回契约、在线服务去重/探测、WMS 元数据失败保护
frontend/src/domains/ol/services/olRemoteServiceAdapter.ts     # WMTS 请求取消与失败后可重试
frontend/src/domains/common/layer-tree/actions/styledKmlExport.ts     # 清除 no-useless-assignment，去掉非空断言
frontend/src/locales/zh-CN/ui.ts                             # ShareDate → ShareData
frontend/src/locales/en-US/ui.ts                             # ShareDate → ShareData
frontend/tests/config/appVersion.test.ts                     # 新增版本基线与合并回归（3 项）
frontend/tests/data-import/importErrorMessage.test.ts        # 新增错误可定位性回归（4 项）
frontend/tests/cesium/importPipeline.test.ts                 # 增加隐藏 Cesium 时取消与迟到清理回归
frontend/tests/ogc/remoteImportPipeline.test.ts               # 增加 WMTS 取消重试、WMS 元数据失败回归
```

暂存区既有范围（本批归并，实现未改写）：见 CHANGELOG V3.7.34 条目所链各过程日志的「变更文件清单」；结构树已登记本批新增文件（`appVersion.ts`、`billboardReuseFix.ts`、`pipeline/*`、`cesiumImportResources.ts`、`cesiumImportHealth.ts`、`cesiumLayerLabel.ts`、`olLayerLabelOverlay.ts`、`remoteServiceImport.ts`、`importTransaction.ts`、`useDataImportCoordinator.ts`、`importIntake.ts`、`useImportActivity.ts`）。

## 遗留与风险

- 自动化测试不能替代 WebGL/GPU、真实服务、大文件和移动端真机验收；**人工验收按 [`2026-12-14-v3734-acceptance-test-plan.md`](../../../TODO/2026-12-14-v3734-acceptance-test-plan.md) 执行**（A 组与 A6/B1/C5/C10/D2/D5/F1–F3 为关键回归，G 组须真机）。
- 本轮不暂存修复；用户需要审查暂存快照与工作区修复后自行决定提交。
- 初始索引 SHA-256：`E9B837C7B1FAB8A05E0B35CAF17BDDF4C9AE5AAA9235BADEE1A162AB181B4F77`。
- 代码侧遗留已清零：`eslint src` 0 error / 0 warning；`loadCustomMap` 返回契约、在线服务补偿守卫、KML 导出 lint、文案目录名错字四项均已收口，明细见 `Docs/TODO/bugfix-optimization-plan.md`。
- 仍属方案性遗留（非缺陷）：两段式版本号（`V3.7`）若成为正式格式，需同步 `CheckVersionConsistency.py` 的三段式正则。
