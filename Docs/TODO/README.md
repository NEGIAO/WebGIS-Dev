# TODO 索引（方案与待办）

> **本文件是 `Docs/TODO/` 的唯一索引入口。** 接手时先读本页，再决定打开哪一篇。
> 建立于 V3.6.37（2026-11-01）。此前该目录无索引，23 个文件平铺、13 个无状态字段，无法判断哪些还活着。

---

## 一、状态机（唯一合法取值）

每个方案文件**必须**在文件头部写明 `> 状态：<取值>`。取值只能是下列六种之一：

| 状态 | 含义 | 处置 |
|---|---|---|
| 🟢 **活跃** | 正在推进的滚动项 | 留在本目录 |
| 🟡 **待批准** | 方案完成，等用户批准（仅出方案模式，确认后再实施） | 留在本目录 |
| 🔵 **实施中** | 部分已落地，剩余项待做 | 留在本目录，须注明已完成阶段 |
| ⏸ **搁置** | 主动暂停，须写明理由与重启条件 | 留在本目录 |
| ✅ **已完成** | 全部落地 | **迁 `archive/`** |
| ⚠️ **待人工确认** | 无法从代码或文档判定 | 留在本目录，标注待查点 |

**归档判据（三重，权重从高到低）**：

1. **代码存在性**（最高）—— 方案声称新增的文件 / 函数 / 配置 key 是否真在仓库中（`grep` 实测）
2. **显式状态行**（高）
3. **完成标记**（低，**仅作辅助**）

> **核验原则**：历史方案中的勾选可能只是设计决策，不能据此归档。Turnstile 曾出现设计标记已勾选但代码缺失；2026-12-12 已实现代码，仍保留真实密钥与部署联调待办。状态必须同时核对代码和验证证据。

---

## 二、活跃方案（本目录）

| 文件 | 状态 | 一句话 | 已完成 / 待做 |
|---|:---:|---|---|
| [`2026-12-30-cesium-instanced-rendering-pipeline-plan.md`](2026-12-30-cesium-instanced-rendering-pipeline-plan.md) | 🔵 实施中 | **Cesium 渲染引擎实例化 / 合批架构升级**（四层渲染金字塔：`PointPrimitiveCollection`/`BillboardCollection`、`GroundPrimitive`/`GroundPolylinePrimitive`、`ExtrudedBuildingBatch`、后端/离线 3D Tiles 1.1 四叉树切片、`VisibilityAnalysis` `PolylineCollection`） | Phase 1（P1.1–P1.9）代码与自动化验证已全绿；待浏览器 WebGL 实机验收；Phase 2（KML 静态旁路/航线密集点/前端一键切片 UI/大点标注）建档跟踪 |
| [`2026-12-29-performance-ux-optimization-master-plan.md`](2026-12-29-performance-ux-optimization-master-plan.md) | 🟢 活跃 | **全栈性能、加载顺序、延迟与用户体验优化总纲**（5 阶段 28 子项 · 含 [`perf-ux-2026-12/`](perf-ux-2026-12/) 详尽子文档与双账号交接协议） | 基线审计与建档已完成，锁定 51.la `screenRecord: true`、OL 主图 `tileHDRendering=true`、Cesium FPS 常开；待从 `P1.1` 串行推进 |
| [`2026-12-18-ui-panel-url-state-plan.md`](2026-12-18-ui-panel-url-state-plan.md) | 🔵 实施中 | **UI 面板树状 ID 与 URL 压缩编码状态同步**（`ui` 参数 · 互斥组 · 三阶段懒恢复） | 一期/二期及三期（`float.ol*`、`cesium.mod.*` bits 44..53、`onPanelUrlEvent` 事件出口）与单测已落地；真机刷新/分享/无权降级待验收 |
| [`2026-12-17-mobile-page-zoom-lock-plan.md`](2026-12-17-mobile-page-zoom-lock-plan.md) | 🔵 实施中 | 移动端整页缩放锁定（方案 B：viewport + 触屏手势锁 + iOS gesture，保留地图双指） | 用户已批准；代码/单测/门禁已落地并归并 V3.7.40，iOS 微信/浏览器真机验证待做 |
| [`2026-12-14-large-data-import-pipeline-plan.md`](2026-12-14-large-data-import-pipeline-plan.md) | 🔵 实施中 | **大数据导入进度与性能治理** | 统一进度/取消/有界调度、JSON Worker、OL 分块/栅格采样、Cesium GLB 与影像预算、轻量样例和居中遮罩已实施；仅代码验证，最终界面/触屏与真实数据矩阵待验收 |
| [`2026-12-14-unified-data-import-pipeline-plan.md`](2026-12-14-unified-data-import-pipeline-plan.md) | 🔵 实施中 | **外部数据导入统一生命周期** | P0–P4 代码与 R2-W5 回滚/租约/取消竞态/健康恢复单测已落地；待真实 WebGL、大文件与触屏验收 |
| [`2026-12-14-cesium-performance-grounding-rendering-unification-plan.md`](2026-12-14-cesium-performance-grounding-rendering-unification-plan.md) | 🔵 实施中 | **Cesium 性能、贴地与渲染历史债务统一调研** | V3.7.64 已开启 `ENABLE_REQUEST_RENDER_MODE = true`、上线四层渲染金字塔、逐栋建筑贴地与贴地 3.0 精修；仅剩真实多设备 GPU 性能基线与陡崖/倾斜摄影实机验收 |
| [`2026-12-14-v3734-acceptance-test-plan.md`](2026-12-14-v3734-acceptance-test-plan.md) | 🟢 活跃 | **V3.7.34 全功能人工验收清单**（A–H 八组） | 方案已成文；A 组与 B1/C5/C10/D2/D5/F1–F3 为关键回归，G 组须真机，结果待执行回填 |
| [`2026-12-13-unified-symbolization-labeling-plan.md`](2026-12-13-unified-symbolization-labeling-plan.md) | 🔵 实施中 | **OL/Cesium 统一符号化与标注系统** | P0–P4 代码与 R2-W5 分类极值/表达式截断/持久化兼容单测已落地；待视觉/GPU/真机验收 |
| `bugfix-optimization-plan.md` | 🟢 活跃 | **滚动修复主规划**（P0–P3）+ **2026-12-18 配置口径与行为决策台账**（7/7 已闭环） | 7 项决策台账已全部在代码中落地（#4 于 W5-A 收口）；真机/密钥验收项保留跟踪 |
| [`proxy-ssrf-hardening-plan.md`](proxy-ssrf-hardening-plan.md) | ✅ 已完成 | SSRF 防护历史方案归档入口 | 仅保留旧路径转向，正文与状态见 archive；不作为新的实施任务 |
| [`2026-11-28-ogc-standard-map-services-alignment-plan.md`](2026-11-28-ogc-standard-map-services-alignment-plan.md) | ✅ 已完成 | OGC 标准服务对齐历史方案归档入口 | 仅保留旧路径转向，正文与状态见 archive；不作为新的实施任务 |
| [`2026-11-28-remove-legacy-basemap-category-group-plan.md`](2026-11-28-remove-legacy-basemap-category-group-plan.md) | ✅ 已完成 | 旧底图分类移除历史方案归档入口 | 仅保留旧路径转向，正文与状态见 archive；不作为新的实施任务 |
| `2026-12-13-basemap-panel-bidirectional-binding-plan.md` | 🔵 实施中 | **面板底图选择与地图引擎瓦片双向绑定**（Georef / 下载面板 ↔ OL / Cesium） | V3.7.32 方案 A 及 R2-W5 双引擎防抖/MVT 拒收保护/Wayback 同步单测已落地；待实机验收 2D/3D 与 URL 深链场景 |
| `2026-12-12-legacy-backlog-closeout-plan.md` | 🔵 实施中 | 遗留盘点集中收口 | 本轮 SMTP、CI、搜索、图层状态与 UI P1/P2 修复及自动化验证完成；外部实机/Worker 验收和 UI P3 分类迁移仍待推进 |
| `2026-12-12-legacy-todo-followthrough-plan.md` | 🔵 实施中 | 遗留第二批实施与文档对账 | 引擎切换回归、子层透明度、Turnstile、UI令牌与auth加载修复完成；外部验收及逐体贴地限制见方案 |
| `2026-11-23-agent-tool-expansion-plan.md` | 🔵 实施中 | Agent 工具能力扩展 | V3.7.9 双引擎分发及 R2-W5 注册表/Schema 对齐与边界拒收单测已落地；仍待真实模型多轮实机验收 |
| `2026-11-25-auth-issuance-architecture-plan.md` | 🔵 实施中 | 会话签发收敛、landing 零签发 | V3.7.13 A2 已获批并实施；剩 Network 与分享/失效会话实机验收，原待确认段失效 |
| `2026-11-26-ip-city-persistence-plan.md` | 🔵 实施中 | 统一 IP 地理中枢与城市持久化 | V3.7.14 已实施，最终用 M2 惰性消费；剩真实公网 sessions/在线表/缓存验收 |
| `2026-11-28-online-mirror-session-subset-plan.md` | 🔵 实施中 | **在线镜像表收敛为 sessions 子集**：tracker 候选 + session 指纹双闸，剔除幽灵在线行（V3.7.16 已落地） | P1 与 P2（`statistics_heartbeat` 标活前校验 `session_sig` + 回归测试）已实施；待线上实测验收 |
| `2026-11-28-no-anonymous-token-plan.md` | 🔵 实施中 | **废除无 token 匿名通道**：所有身份必须持有 sessions 有效 token，仅 `s=1` 前端无感签发（V3.7.16 已落地） | 已实施；应急游客开关待评估 |
| `guest-identity-governance-plan.md` | 🔵 实施中 | 游客身份治理：require_login fail-closed + 服务端签发游客 token（限频）+ 废随机 uid + 记录 90 天清理（P1-4 三项打包，V3.7.6 已落地） | 实机八步验证待用户（含 HF Secrets 配置 `GUEST_TOKEN_SECRET`） |
| `2026-11-30-five-level-administrative-divisions-plan.md` | 🔵 实施中 | 五级行政区划扩展 | P1–P4、层级徽标、跨层级搜索与坐标落区 UI 均已实施；公开 Worker 实测 403/1010，待部署/访问与真机验收 |
| `2026-12-08-ui-primitives-plan.md` | 🔵 实施中 | UI 原语层建设 | P0–P2 已实施；R2-W4 当前 z-index 0、SVG 12、hex **172**（自 712 → 435 → 319 → 172 棘轮收紧），Top 15 面板补 132 个显式按钮 `type`；桌面触屏待验收 |
| `2026-11-08-per-model-terrain-clamp-plan.md` | ⏸ 部分替代 | 逐体 3D Tiles / 多模型 GLB 真地形贴合 | GeoJSON/SHP 建筑群已落地真逐栋贴地+裙边，3D Tiles 已落地贴地 3.0；仅单文件多栋打包 GLB 与私有缓冲改写路线搁置 |
| `account-panel-ui-optimization.md` | 🔵 实施中 | 账号面板 UI 优化 | 代码已于 V3.4.55 实施；仅待本文第 4 节桌面/触屏/全屏实机验收，旧 2/8 计数失效 |
| `loading-performance-optimization-plan.md` | 🔵 实施中 | 登录页 / 首屏加载性能 | 批次 1+2 与关闭录屏已实施；批次 3 资源/仓库治理建议仍待处理，旧 1/4 计数失效 |
| `plan-download-async-l2-ttl.md` | 🔵 实施中 | 下载异步任务 + L2 TTL + 账号绑定 | V3.5.13 已实现，V3.7.28 恢复主后端；剩真实图源/账号隔离/TTL 验收，旧 7/5 计数失效 |
| `2026-08-20-planar-route-migration-proposal.md` | 🔵 实施中 | 面状航线迁移方案 | V3.5.27 已以无头控制器落地；剩真实地形、KMZ 往返与面板操作验收，不再新增原浮层依赖 |
| [`2026-10-31-turnstile-auth-hardening-plan.md`](2026-10-31-turnstile-auth-hardening-plan.md) | 🔵 实施中 | Turnstile 人机校验加固 | V3.7.39 起仅发码（send_code）与僵尸验证（presence_verify）触发，登录移除 Turnstile，发码改内嵌门禁通过后才可点击；前后端定向回归完成，真实 key/hostname/HF 出网超时/触屏联调待完成 |
| `cesium-toolpanel-migration-plan.md` | 🔵 实施中 | CesiumToolPanel 与统一 TOC 能力对账 | 高程/材质/重定位/拉伸已接实际 adapter；无效叠加层控件与死 prop/emit 修复，真实 WebGL 待验收 |
| `plan-ovital-tdtkey-l2.md` | 🔵 实施中 | 奥维 tdtkey L2 主/备用密钥池 | V3.5.24 综合版已实现池化及失败自动轮换；真实 key、双引擎与下载器实机验收待完成 |
| `route-fly-module-plan.md` | 🔵 实施中 | 路线漫游 RouteFly | 控制器、工作集 TOC 与工具面板已落地；待地形采样、第一/第三人称和退出清理实机验收 |
| `tencent-building-import-plan.md` | 🔵 实施中 | 腾讯建筑抓取自动入库 | V3.6.11 已落地且扩为多源面板；真实源/取消/自动入库/双引擎 TOC 与 GeoJSON 回环待验收 |
| `2026-10-25-tileset-large-area-terrain-fit-plan.md` | ✅ 主体落地 | 3D Tiles 大范围地形贴合 | P0/P1 已于 V3.6.26 落地；V3.7.36–V3.7.64 已以「贴地 3.0」（紧包络各向异性网格 + 基线/残差拆分 + 视野局域高密子网格 + 统一 shader 槽位）解决大起伏贴合 |
| `remote-service-sublayer-independent-layers-plan.md` | 🔵 实施中 | 在线服务子图层独立渲染与透明度 | 保留一服务一记录；WMS/WMTS/ArcGIS 动态子层独立句柄，10 项双引擎回归完成，真实图源待验收 |
| `2026-10-17-landing-njnu-14-items-plan.md` | 🔵 实施中 | 落地页 14 条借鉴清单 | V3.6.20 已落地主要条目；尚缺完整逐项视觉验收记录，不以旧 Vue 行数推断状态 |
| `OverPassApiIntegration/` | 🔵 调研 | OverPass API 集成调研目录 | 非方案文件，保留 |

---

## 三、归档方案（`archive/`）

以下方案经**代码存在性核验**确认已落地，或已明确作废。正文迁入 `archive/` 后仍可检索；新归档保留原路径的简短转向页，历史日志与代码注释的链接不必改写。

| 文件 | 落地版本 | 核验依据 |
|---|---|---|
| [backend-reorg-plan.md](archive/backend-reorg-plan.md) | V3.5.40–43 | Phase0/1/2 与 import app 门禁历史已关账；V3.6.5 代理/纠偏及对应测试迁出，不重建旧目录 |
| `agent-override-key-leak-plan.md` | V3.4.63 | `backend/api/agent_chat/utils.py` 含 `_is_disallowed_override_host` / `_coerce_ip_literal` |
| `cesium-ground-placement-unification-plan.md` | V3.6.27（P0–P2） | `composables/terrain/groundPlacement{Capabilities,Registry,Service}.ts` 存在 |
| `engine-aware-map-operations-migration-plan.md` | V3.5.32（P0–P2） | `drawEntityFactory` / `cesiumLayerNodeBuilder` 含 category 路由 |
| `requestrendermode-plan.md` | V3.4.61 + V3.4.64 | `composables/interaction/useCesiumRenderMode.js` 存在 |
| `unified-layer-management-refactor-plan.md` | V3.5.31（P0–P2） | `domains/common/layer-tree/` 完整存在 |
| `configuration-architecture-plan.md` | V3.4.6–V3.4.13（全阶段） | 状态行「全部阶段已落地」+ `Architecture/configuration-three-tier.md` |
| `next-sprint-bugfix-and-optimization.md` | — | 自我声明「历史归档」，内容已并入 `bugfix-optimization-plan.md` |
| `next-session-prompt-rendering.md` | — | 接续提示词模板，引用 `Force_command v2` 与 `26-07-26` 旧路径，已被 `Guide/handover.md` 取代 |
| `2026-11-01-bot-pr-handling-guideline-plan.md` | V3.6.37 | 规范 §12 机器人 PR 处置指引，方案已全量落地 |
| `2026-11-28-recommended-basemap-explicit-plan.md` | V3.7.16 | `definitions/category-recommended.ts` 含 20 条 preset id；`registry.ts` 按 `RECOMMENDED_PRESET_IDS` 判定；旧 `RECOMMENDED_FIRST_N` / `CATEGORY_OVERRIDES` 零残留 |
| `2026-11-28-tile-order-and-tuxin-correction-fix.md` | V3.7.16 | 206 条定义 order 连续 1..206（`check:layer-definitions` OK）；图新 geovisearth 三条 WGS 变体无 correction；`imagery_tuxin_wgs` 定义已删、preset stack 改指 `imagery_tuxin` |
| `2026-11-28-tile-proxy-architecture-review.md` | V3.7.16 | 架构文档 §3.4 三层代理已落地；`resolveTileUrl` 的 `tileProxyMode` 死参数零残留；临时 `renumber.cjs` 已清理 |
| `2026-11-01-docs-organization-governance-plan.md` | V3.6.37 | 文档治理（目录按生命周期分层 / TODO 索引 / Force_command 精炼），方案已全量落地 |
| `2026-11-30-unified-query-source-registration-plan.md` | V3.7.20（原 V3.7.28–V3.7.29） | `common/data-protocol/querySource.ts` 存在；MapContainer 仅 emit `query-result`；旧 `feature-selected`/`service-feature-query` 零残留 |
| [`2026-11-13-vue-component-refactor-plan.md`](archive/2026-11-13-vue-component-refactor-plan.md) | V3.7.1 | 完成日志明确 72/72 范式化、十个大模块拆分；本轮范式门禁覆盖 81 个组件，原路径保留历史链接转向页 |
| [`2026-11-27-agent-capability-registry-plan.md`](archive/2026-11-27-agent-capability-registry-plan.md) | V3.7.16 批次 | 注册表、按需提示词和回归断言已完成，现行 agentCapabilityRegistry.ts 持续使用；原路径保留转向页 |
| [`2026-11-27-basemap-catalog-requirements.md`](archive/2026-11-27-basemap-catalog-requirements.md) | V3.7.16 | 阶段 1–4 已落地，现行设计见 `Architecture/basemap-catalog-redesign.md`；原路径保留转向页 |
| [`2026-11-28-remove-legacy-basemap-category-group-plan.md`](archive/2026-11-28-remove-legacy-basemap-category-group-plan.md) | V3.7.16 | 旧 `LayerCategory` / `LayerGroup` / `legacyCategory` / `getLayerCategory` / `getLayerGroup` 零残留（2026-12-13 核验） |
| [`2026-11-28-ogc-map-services-complete-plan.md`](archive/2026-11-28-ogc-map-services-complete-plan.md) | V3.7.17–V3.7.30 | WMS/WMTS/MVT/XYZ 完整路径与独立子层透明度已落地；真实图源实机验收保留在滚动规划，原路径保留转向页 |
| [`2026-11-28-ogc-standard-map-services-alignment-plan.md`](archive/2026-11-28-ogc-standard-map-services-alignment-plan.md) | 已取代 | 被 `2026-11-28-ogc-map-services-complete-plan.md` 取代的方案底稿，直接归档 |
| [`2026-12-01-layer-geometry-metrics-plan.md`](archive/2026-12-01-layer-geometry-metrics-plan.md) | V3.7.21 | OL 面积/长度几何指标已实施（Cesium 只读限制已定界）；原路径保留转向页 |
| [`2026-12-08-sidepanel-ui-alignment-plan.md`](archive/2026-12-08-sidepanel-ui-alignment-plan.md) | V3.7.24 | SidePanel 工具面板 UI 对齐已实施；原路径保留转向页 |
| [`2026-12-11-download-backend-restore-enhance-plan.md`](archive/2026-12-11-download-backend-restore-enhance-plan.md) | V3.7.28 | 瓦片下载已回归主后端 `domains/tiles/download/` 并挂载于 `app.py`；真实图源与配额验收保留追踪，原路径保留转向页 |
| [`2026-12-11-geotiff-ai-roundtrip-plan.md`](archive/2026-12-11-geotiff-ai-roundtrip-plan.md) | V3.7.28–V3.7.30 | GeoTIFF↔PNG 往返、4 波段 alpha 与比例预设已实施；GPU/真实影像验收保留追踪，原路径保留转向页 |
| [`plan-download-feature-git-marker.md`](archive/plan-download-feature-git-marker.md) | 已作废 | V3.7.28 起下载域已回归主仓，代码位置标记需求失效；原路径保留转向页 |
| [`proxy-ssrf-hardening-plan.md`](archive/proxy-ssrf-hardening-plan.md) | 已替代 | 通用代理/GCJ 纠偏路由已从后端移除，S3/S4 失去实施对象，直接归档 |
| [`2026-12-13-l3-architecture-debt-proposals.md`](archive/2026-12-13-l3-architecture-debt-proposals.md) | V3.7.32 | L3-A `cesium.d.ts` 真类型、L3-B `ControlsPanel` 迁至 `common/shell`、L3-C `Object.assign` 清零与 `TOCPanel` 拆分、L3-D 3D `exportLayerGeoJson` 闭环及 `P3-5` D1 定界已全量落地 |

---

## 四、命名约定

本目录**历史上并存四套命名**，V3.6.37 起统一如下（**存量不改名**，避免打断 40+ 处跨文档引用）：

| 形态 | 适用 | 示例 |
|---|---|---|
| `YYYY-MM-DD-<topic>-plan.md` | **新建方案（推荐）** | `2026-11-01-docs-organization-governance-plan.md` |
| `YYYY-MM-DD-<topic>-proposal.md` | 早期提案（存量） | `2026-08-20-planar-route-migration-proposal.md` |
| `<topic>-plan.md` / `plan-<topic>.md` | 专题计划（存量） | `route-fly-module-plan.md` |
| `<topic>.md` | 无后缀（存量） | `backend-reorg-plan.md` 以外者 |

> **为何不统一改名**：这些文件被 `CHANGELOG.md`、`project-structure.md`、各期维护日志引用 40+ 处；改名会让历史引用全部失效，而历史日志按 `Force_command.md` 归档约定不可改写。**用索引解决「找不到」，不用改名解决「不整齐」。**

---

## 五、维护义务

1. **新增方案**：建文件 → 头部写 `> 状态：` → 在本索引第二节加一行。
2. **方案完成**：改状态为 ✅ → 正文迁 `archive/` → 索引移到第三节并补「核验依据」。若有历史日志引用，原路径可保留仅含归档链接的转向页；转向页不计活跃方案。
3. **方案废弃**：状态改 ⏸ 或直接迁 `archive/` 并注明理由，**不删除**历史记录。
4. **收尾更新**：若本次触碰了某个方案，同步更新其状态与本表。

---

## 相关文档

| 文档 | 用途 |
|---|---|
| [`../Force_command.md`](../Force_command.md) | Agent 强制执行规范（边界 / SOP / DoD） |
| [`../Guide/handover.md`](../Guide/handover.md) | 接手导航 |
| [`../Guide/dev-conventions.md`](../Guide/dev-conventions.md) | 分层边界 / 技术约定 |
| [`../Guide/project-structure.md`](../Guide/project-structure.md) | 目录树唯一权威 |
