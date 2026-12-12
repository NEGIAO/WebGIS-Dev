# 遗留待办第二批实施与验证

- 日期与时间：2026-12-12 20:31（Asia/Shanghai）
- 任务等级：L3
- 版本：V3.7.32；并行影像比例任务已占用 V3.7.31，按规范顺延，保留其代码与日志。
- 授权：用户“全部修复吧”“修复里代办，更新文档”。本批不执行 Git 写操作，不发布外部服务。

## 问题分析

核心症状：引擎切换时序缺自动化回归；远程服务子层无法独立透明度；UI 栈层与状态色有硬编码；Turnstile 停留在旧方案；auth 混用动静态导入；旧文档把已实现或后续迁出的能力仍列作未施工。

根因：启动视图与 URL 状态竞争，服务记录与渲染句柄被旧方案错误绑定为一对一，原始设计勾选与代码存在性混淆，业务入口与弹层能力没有逐层验证。

受影响模块：app 编排、双引擎远程图源、共享 TOC、用户认证/发码、UI 主题及 TODO/结构树/版本。实施前分析与取舍已先落 [第二批方案](../../../TODO/2026-12-12-legacy-todo-followthrough-plan.md)。

## 解决方案与修改原因

1. 提取 resolveOlViewForConversion，测试真实 useHomeEngineSwitch 编排，覆盖冻结、回滚与异常释放；不以仅测试示例函数代替编排回归。
2. 保持一服务一记录与稳定 TOC id，在 WMS/WMTS/ArcGIS 动态协议按子层独立渲染；父透明度乘子层透明度，避免破坏 URL 与 identify 服务级登记。
3. WMS 按注册时 LAYERS 建立按名样式快照，支持子集、重排、删除与重注册；样式变更重建图源，透明度变更只更新句柄。
4. 按模块迁移层级/状态色/通用图标；保持地图调色板与专用图形的语义，不通过新增豁免压低计数。修复全屏账号面板覆盖下拉、导航选择器覆盖 toast。
5. Turnstile 提供 off/log/enforce，默认 off；运行时公开配置只含 mode/sitekey，固定官方校验地址、匹配 action/可选 hostname。每次操作新挑战，清理并发/超时/卸载；忘记密码挑战挂在弹层内部，关闭即取消。
6. 发码在邮箱限频外增加独立 IP 原子窗口（默认 5 次/60 秒），避免轮换邮箱/UA逃逸；不复用登录失败桶。信任链采用现有身份 IP 提取器，部署代理边界仍需实机确认。
7. auth.ts 改轻量签名门面，HTTP 实现移 authEndpoints.ts，调用时才加载；保持同步 OAuth 跳转，不拉整个 API 聚合桶进入 store。
8. CesiumToolPanel 按实际回调能力显示叠加层控件，移除无效 Ion prop/emit 绑定；保留实际 Ion 状态、导入入口和有效数据卡片。
9. 后端历史重构依据 Phase2/关账/迁出日志归档，原入口留转向；不把迁出的代理、纠偏或旧 tests/tiles 当作缺文件重新引入。

## 模块与数据流

~~~mermaid
flowchart LR
  VIEW[引擎切换] --> RESOLVE[有效实时或URL视图]
  TOC[TOC子层操作] --> REG[服务记录/选择/顺序/透明度/样式映射]
  REG --> OL[OL独立子层]
  REG --> CE[Cesium独立imagery]
  STORE[main/store/guest] --> FACADE[auth轻量门面]
  FACADE -->|调用时加载| HTTP[authEndpoints/HTTP]
  FORM[当前登录或重置表单] --> WIDGET[单次挑战]
  WIDGET --> CF[Cloudflare官方脚本]
  FORM --> HTTP
  HTTP --> ROUTE[后端认证与发码]
  ROUTE --> LIMIT[独立IP窗口/邮箱限频]
  ROUTE --> VERIFY[官方Siteverify]
~~~

现行架构及图示详见 [认证与远程子层边界](../../../Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md)，供用户审查。

## 影响范围与配置

只新增登记配置，不修改生产 deploy/.env、deploy/.env.local 或真实密钥；清单以 deploy/.env.example 与 backend/config/catalog.py 为准。公开配置无 secret，后端日志不输出 token/secret/第三方正文。

WMS 拆分会增加请求数，服务端组合样式可能与客户端分层混合不同。MVT source-layer、ArcGIS 缓存图层仍遵循原能力限制。旧无子层元数据 ArcGIS 保留整服务路径。

## 性能指标

未实测真实瓦片吞吐或 GPU 性能。UI 门禁计数：数值 z-index 82→0；原生 select 0→0；内联 SVG 61→58；十六进制颜色 975→841。此计数衡量维护规则，不代表帧率或首屏性能提升。
认证混用导入告警已消除；Vite 大 chunk 告警保留，未提高告警阈值。

## 测试方案

### Agent 已执行

| 项目 | 实际结果与边界 |
|---|---|
| vue-tsc / ESLint | 完整 src/tests 类型检查通过，ESLint --max-warnings=0 通过 |
| 前端 Vitest | 20 文件 / 170 项通过；含8项引擎切换、10项远程子层、9项挑战、1项认证惰性边界；同时覆盖并行影像比例8项 |
| 后端 pytest | .venv Python：307 项通过、10 子测试；包含18项Turnstile与7项发码IP回归；线程异常升级为错误启用 |
| 后端警告 | 8项既有依赖/接口弃用警告，另 pytest-asyncio 提示默认fixture作用域未配置；未伪报零警告 |
| 仓库门禁 | StructureTree、Documentation、ConfigRegistry、DomainDeps、VueParadigm、UiConventions、VersionConsistency 全通过；frontend/src 819文件、backend 117项、顶层TODO37项；无反向域依赖；catalog172/VITE13 |
| 门禁fixture | unittest 9 项通过 |
| 图层定义与底图目录 | 307 definitions/order连续/stack解析通过；292 presets、20AMAP/30Google组合、26recommended通过 |
| Vite production build | 仓库外输出 WebGIS-Dev-artifacts/legacy-todo-followthrough-build；构建成功，auth混用导入告警消除；大chunk告警仍存在 |
| 平台红线 | 扫描 backend/deploy/frontend/src/.github（排除虚拟环境/缓存）；命中仅体积云 maxRayDistance/raymarch 假阳性，已逐条核验 |
| 生产基线 | 私网开放/通配allow-host/零限频违规模式未命中；未改生产env |
| Diff | git diff HEAD --check 通过；未提交/推送/重置/切分支，保留既有暂存分布 |

### 待用户实机验证

1. 桌面/触屏切换 OL/Cesium，启动未稳定时切换、失败重试、连续切换，检查视野与 URL；真实地形/GPU视觉不由注入测试覆盖。
2. 真实 WMS/WMTS/ArcGIS 动态图源检查子层样式/显隐/拖序/透明度/删除/identify，比较请求吞吐与服务端样式。
3. 全屏账号面板打开下拉，核验模态、弹层与 toast 堆叠，检查导航选择器与三类 Lucide 图标触屏目标。
4. 使用真实站点密钥先 log 观察，再决定 enforce 与异常策略；检查忘记密码弹层挑战可交互、关闭取消、过期重试及游客/OAuth豁免，核对HF出网和国内脚本可达性。
5. 检查发码IP信任链与限频，真实邮件由用户环境发出；本批未发送邮件。
6. 真实 WebGL 检查 TOC 高程、材质、GLTF重定位、栅格拉伸；本轮没有提供逐体贴地实现。

## 变更文件清单

- `Docs/Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/Guide/CHANGELOG.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/Guide/backend-structure.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/Guide/frontend-structure.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/Guide/project-structure.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/LLM_record/26-12/2026-12-12/2026-12-12-legacy-todo-followthrough.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/2026-11-08-per-model-terrain-clamp-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/2026-12-08-ui-primitives-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/2026-12-12-legacy-todo-followthrough-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/README.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/archive/backend-reorg-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/backend-reorg-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/bugfix-optimization-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/cesium-toolpanel-migration-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `Docs/TODO/remote-service-sublayer-independent-layers-plan.md`：方案/索引/结构/版本或本批维护记录同步。
- `README.md`：本批交付元数据同步。
- `Scripts/ui-conventions-baseline.json`：收紧UI棘轮，未新增豁免。
- `backend/api/auth/models.py`：可选有界挑战token。
- `backend/api/auth/routes.py`：挑战guard与发码IP闸路由接线。
- `backend/api/auth/throttle.py`：独立发码IP原子窗口与容量/过期控制。
- `backend/api/auth/turnstile.py`：官方验证、模式、action/hostname与异常策略。
- `backend/config/catalog.py`：配置元数据前置登记。
- `backend/config/public.py`：仅公开挑战mode/sitekey。
- `backend/tests/test_send_code_throttle.py`：对应模块行为与边界自动化回归。
- `backend/tests/test_turnstile.py`：对应模块行为与边界自动化回归。
- `deploy/.env.example`：配置登记与非密默认值。
- `frontend/src/api/backend/auth.ts`：轻量认证门面与同步OAuth入口。
- `frontend/src/api/backend/authEndpoints.ts`：按需加载的HTTP实现与挑战载荷。
- `frontend/src/app/HomeView.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/LandingView.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/NotFoundView.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/OAuthCallbackView.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/PrivacyPolicy.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/RegisterView.ts`：按当前表单选择挑战宿主与认证编排。
- `frontend/src/app/RegisterView.vue`：登录与忘记密码弹层内挑战宿主。
- `frontend/src/app/TermsOfService.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/components/AuthDecorBackground.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/components/AuthGlobeStage.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/app/composables/resolveOlViewForConversion.ts`：引擎视图/TOC动作或发码挑战编排。
- `frontend/src/app/composables/useAuthVerificationFlows.ts`：引擎视图/TOC动作或发码挑战编排。
- `frontend/src/app/composables/useHomeEngineSwitch.ts`：引擎视图/TOC动作或发码挑战编排。
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`：引擎视图/TOC动作或发码挑战编排。
- `frontend/src/assets/theme.css`：语义状态色、局部栈层和全屏层级令牌。
- `frontend/src/assets/ui-panel-theme.css`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/cesium/components/CesiumAdvancedEffects.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/cesium/components/CesiumContainer.vue`：废弃面板绑定清理与层级令牌。
- `frontend/src/domains/cesium/components/CesiumToolPanel.ts`：实际回调能力控制与废弃绑定清理。
- `frontend/src/domains/cesium/components/CesiumToolPanel.vue`：无效叠加层控件隐藏与层级令牌。
- `frontend/src/domains/cesium/modules/fluid-simulation/FluidSimulationPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/cesium/modules/player-controller/NavTargetPicker.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/cesium/modules/shallow-water/ShallowWaterOverlay.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/cesium/services/cesiumRemoteServiceAdapter.ts`：Cesium独立imagery、透明度与样式。
- `frontend/src/domains/common/basemap/remoteServiceNodeBuilder.ts`：TOC子层透明度能力。
- `frontend/src/domains/common/basemap/remoteServices.ts`：子层状态、有效透明度、WMS稳定样式与元数据清理。
- `frontend/src/domains/common/chat/components/ChatInputBar.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/chat/components/ChatMessageList.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/compass/components/PalaceExplanationPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/components/ExtentPicker.vue`：本批仅层级令牌；其余画幅逻辑属并行任务。
- `frontend/src/domains/common/layer-tree/components/LayerPropertiesDialog.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/layer-tree/components/TOCPanel.ts`：视图能力与Lucide组件注册配套。
- `frontend/src/domains/common/layer-tree/components/TOCPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/shell/ResizeHandle.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/shell/SidePanel.ts`：视图能力与Lucide组件注册配套。
- `frontend/src/domains/common/shell/SidePanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/user/components/AdminControlPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/user/components/ApiManagementPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/user/components/FloatingAccountPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/common/user/components/TurnstileWidget.ts`：运行时配置与挑战宿主生命周期。
- `frontend/src/domains/common/user/components/TurnstileWidget.vue`：挑战状态视图与触屏宿主。
- `frontend/src/domains/common/user/composables/useTurnstile.ts`：官方脚本加载与一次性挑战控制器。
- `frontend/src/domains/common/user/stores/useAuthStore.ts`：深导入轻量认证门面，保持按需HTTP边界。
- `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts`：深导入轻量认证门面，保持按需HTTP边界。
- `frontend/src/domains/ol/components/AdministrativeDivisionPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/components/ControlsPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/components/MapContainer.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/components/MapDownloader.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/components/MapSwipeController.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/components/MyDownloadTasks.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/layer/components/AttributeTable.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/search/components/LocationSearch.vue`：UI层级/状态色/图标的本批分类迁移。
- `frontend/src/domains/ol/services/olRemoteServiceAdapter.ts`：OL独立子层请求、透明度与样式。
- `frontend/src/locales/en-US/account.ts`：挑战状态双语文案。
- `frontend/src/locales/zh-CN/account.ts`：挑战状态双语文案。
- `frontend/src/main.ts`：深导入轻量认证门面，保持按需HTTP边界。
- `frontend/tests/auth/authLazyBoundary.test.ts`：对应模块行为与边界自动化回归。
- `frontend/tests/auth/turnstile.test.ts`：对应模块行为与边界自动化回归。
- `frontend/tests/ogc/remoteSublayerRendering.test.ts`：对应模块行为与边界自动化回归。
- `frontend/tests/ui/uiPrimitives.test.ts`：对应模块行为与边界自动化回归。
- `frontend/tests/url-state/homeEngineSwitch.test.ts`：对应模块行为与边界自动化回归。

共享文件中并行影像比例任务的 GeorefStudio、ExtentPicker 画幅逻辑、misc 语言与对应测试不计本批新增功能；本批在重叠视图仅处理层级令牌。来源不明的快捷方式保留现状。

## 遗留与风险

- 逐体 3D Tiles/合批 GLB 贴地仍缺可验证实现路线与代表性资源/GPU验收；整体偏移不等于逐体贴地。
- UI P3 仍有 841 个十六进制色值及 58 处内联 SVG，需按 UI/地图/专用图形分类；本批未声称项目待办清零。
- Turnstile 真密钥、hostname、HF出网与交互验收未完成，默认关闭；网络异常默认放行的取舍已明确记录。
- Worker 此前外部访问返回 403/1010，未绕开防护或发布；真实图源与触屏/GPU仍待验收。
- 生产构建仍有大 chunk 告警；后端现有依赖弃用告警未归零，不通过屏蔽告警宣称零风险。
- 原生浏览器初始化此前因本机运行组件缺失失败，本轮未伪报浏览器实机通过。
- 保留既有暂存状态，不提交、不推送；未删除非任务文件。
