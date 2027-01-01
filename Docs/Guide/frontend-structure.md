# 前端文件结构

> 📌 本文件是前端 `frontend/src/` 的**唯一权威目录树**（Single Source of Truth）。
> 返回 [项目结构总览](project-structure.md) · [根 README](../../README.md) · [前端 README](../../frontend/README.md)
>
> ⚠️ **维护规则**：任何前端文件的增删改都必须同步更新本文件，保持树与实际代码一致。

---

```text
frontend/src/
├── App.vue
├── App.ts  # 根组件实例层（全局壳组件挂载）
├── cesium-shim.ts  # Cesium ESM 垫片（CDN window.Cesium 桥接）
├── cesium.d.ts  # Cesium 官方 TypeScript 类型桥接（Source/Cesium.d.ts）与 shim 扩展声明（cesiumReady / ensureCesiumLoaded 等）
├── main.ts  # 应用入口（挂载 Router/Pinia；V3.7.40 挂载前安装移动端整页缩放锁；V3.7.48 挂载前安装分片加载失败整页恢复）
├── vue-shims.d.ts  # .vue 单文件组件模块声明（.ts 动态 import .vue 组件时使用）
├── shims-modules.d.ts  # 第三方无类型声明模块补充（echarts 等）
├── api/
│   ├── blobError.ts  # blob/JSON 错误体解析（后端文案还原；主站 client 与下载节点共用）
│   ├── download.ts  # 底图下载任务 API
│   ├── georef.ts  # 坐标回注 API（estimate / export PNG / restore GeoTIFF / restore-vector / restore-3d，不扣下载配额；V3.7.38 增两类端点）
│   ├── georefGrid.ts  # 大范围分幅切割 ZIP 导出、多子图融合合并与分幅进度类型 API
│   ├── geocoding.ts  # 天地图/高德地理编码
│   ├── httpStatusMap.ts  # HTTP 状态码 + 高德 infocode 统一映射
│   ├── index.ts  # 路由与守卫
│   ├── locationSearch.ts  # 地点搜索 API
│   ├── map.ts  # 地图业务 API
│   ├── quotaGuard.ts  # 计费调用前置额度检查（/auth/me 快照 20s 缓存）
│   ├── quotaNotice.ts  # 402 额度耗尽统一提示与快照缓存（按角色给提额出路）
│   ├── weather.ts  # 高德天气业务封装（前端直连；与 backend/weather.ts 后端代理同名不同义）
│   └── backend/
│       ├── admin.ts  # 管理后台接口
│       ├── agent.ts  # AI Agent 接口（三通道：后端代理/默认 AI/个人 Key，override 成对透传）
│       ├── agentDirect.ts  # 个人 Key 浏览器直连 OpenAI 兼容端点（SSE/非流式 + CORS 回退判定）
│       ├── auth.ts  # 轻量认证门面（保留签名/同步 OAuth，调用时加载 HTTP）
│       ├── authEndpoints.ts  # 认证 HTTP 实现（登录/注册/发码与偏好，按需加载）
│       ├── client.ts  # axios 实例、拦截器、错误处理
│       ├── index.ts  # 路由与守卫
│       ├── location.ts  # 地理编码/定位接口
│       ├── runtime.ts  # 前端运行时地图 token 配置接口
│       ├── spatial.ts  # 空间分析接口
│       ├── statistics.ts  # 统计/消息/公告
│       └── historicalImagery.ts  # 历史影像（Wayback 等）接口封装（目录 + tile-info/changes/viewport-changes 元数据查询类型与 API + resolveWaybackTileUrl）
├── app/
│   ├── HomeView.vue  # 首页（由 lazyHomeViewLoader 加载）
│   ├── HomeView.ts  # 首页实例层（地图/图层/面板/认证状态编排）
│   ├── LandingView.vue  # 根路径宣传主页（南师大风格重构：SectionTitle 三件套 + 三环轨道纹样 + 数字滚动 + 三层技术栈卡 + 锚点导航/scrollspy + 移动端全屏菜单；自持滚动容器）
│   ├── LandingView.ts  # 落地页实例层（数据缓存先行 + 数字滚动 + 入场动效 + 锚点 scroll spy + 移动端菜单）
│   ├── NotFoundView.vue  # 404 页面（notFound.* i18n）
│   ├── NotFoundView.ts  # 404 页面实例层（倒计时与返回首页跳转）
│   ├── OAuthCallbackView.vue  # Google/GitHub/Hugging Face OAuth 回调会话落地
│   ├── OAuthCallbackView.ts  # OAuth 回调落地页实例层（token 解析、会话恢复与路由重定向）
│   ├── PrivacyPolicy.vue  # 隐私政策
│   ├── PrivacyPolicy.ts  # 隐私政策页面实例层（返回导航与国际化文案）
│   ├── RegisterView.ts  # 注册页逻辑脚本（从 RegisterView.vue 抽取的 setup 状态与方法，经 render proxy 调用）
│   ├── RegisterView.vue  # 注册/登录（邮箱 + Google/GitHub/Hugging Face OAuth，全量 i18n + 语言切换；背景装饰挂 AuthDecorBackground + AuthGlobeStage）
│   ├── TermsOfService.vue  # 服务条款
│   ├── TermsOfService.ts  # 服务条款页面实例层（返回导航与国际化文案）
│   ├── components/
│   │   ├── AuthDecorBackground.vue  # 认证页装饰层（底纹渐变 + 经纬网 + 等高线×2 + 散点/点位 + 天光 + 双轨异径逆向椭圆，每轨内套「外/中/核」三环综合圆环（同一 PNG 按 124%/96%/90% 缩放落在不同半径）+ 动态 SVG（流动轨迹 / 定位脉冲 / 自绘星座 / 漂浮宇航员：纯白填充 + 白色包边与落地投影，与脚下线框地球形成材质差）+ 光斑×3；`boost` prop 可加速双轨 PNG 圆环；≤768px 整层关闭）
│   │   ├── AuthDecorBackground.ts  # 认证页装饰背景实例层（轨道环加速与星轨动画参数）
│   │   ├── AuthGlobeStage.vue  # 认证页线框地球（3 条 rx 递减椭圆自转伪造球体 + 2 条纬线 ±5° 慢摆 + conic 扫掠光 + 三层脉冲环 + 差速轨道环 20s / 卫星 13s + 九道流星 3.8~6.7s 错峰；线稿走 --brand-primary-rgb alpha 以适配浅色底，整层透明度由 --globe-opacity 单一开关收敛，球底贴屏幕底边（left 9% + bottom 0 + translateX(-50%)，直径 min(230px,24vw,40vh)），≤1100px 收一档、≤768px 整层关闭）
│   │   ├── landing/  # 落地页各区块子组件（从 LandingView.vue 拆分）
│   │   │   ├── HeroPlayProgress.vue  # 首屏旋律可折叠可拖动进度条（开启声音后按需异步加载）
│   │   │   ├── LandingCtaSection.vue  # CTA 转化卡片与登录方式徽标
│   │   │   ├── LandingFeaturesSection.vue  # 核心功能 13 卡非对称网格
│   │   │   ├── LandingFooter.vue  # 三层页脚与访客统计
│   │   │   ├── LandingHeroSection.vue  # 首屏 Hero 与六枚统计圆币（视口离屏冻结动画、纯合成器背景与节拍）
│   │   │   ├── LandingMobileMenu.vue  # 移动端全屏两级菜单覆层
│   │   │   ├── LandingNavbar.vue  # 顶部透明/玻璃导航条
│   │   │   ├── LandingOssSection.vue  # 开源认可与 Star History 趋势图
│   │   │   └── LandingTechSection.vue  # 三层技术架构与依赖徽章
│   │   └── SectionTitle.vue  # 通用节标题三件套（印章 + 衬线标题 + 罗盘水印；LandingView 各节复用）
│   │   └── SectionTitle.ts  # 通用节标题三件套实例层（印章/标题/副标题 Props）
│   ├── composables/
│   │   ├── resolveOlViewForConversion.ts  # OL→Cesium 视图换算输入解析纯函数（启动未稳定时优先 URL 视图，零经纬度有效）
│   │   ├── useAuthVerificationFlows.ts  # 注册/认证验证码与邮件确认倒计时状态机
│   │   ├── useDataImportCoordinator.ts  # 外部导入 UI 装配：活动引擎寻址、等待统一结果与遮罩生命周期
│   │   ├── useGoogleOneTapAuth.ts  # Google One Tap 鉴权初始化与 SDK 轮询加载
│   │   ├── useHomeCrossEngineTransfer.ts  # HomeView 跨引擎 2D↔3D 图层迁移编排
│   │   ├── useHomeDistrictActions.ts  # HomeView 行政区边界加载与切换动作
│   │   ├── homeEngineViewBridge.ts  # 2D↔3D 视图快照换算、URL Query Patch 构建与 Agent 引擎适配器工厂（R2-W3 拆分）
│   │   ├── useHomeEngineSwitch.ts  # HomeView 2D/3D 引擎切换与 Agent 运行时状态适配器
│   │   ├── useHomeLayerAndMapRouting.ts  # HomeView 图层操作桥接、底图与地图路由编排
│   │   ├── useHomeRasterAndExtentActions.ts  # HomeView 栅格样式/范围框选与回注上图动作
│   │   ├── useHomeTocAndAttributeActions.ts  # HomeView TOC 图层、行政区边界与属性表动作聚合门面
│   │   ├── useHomeVisitLogger.ts  # HomeView 访问记录上报逻辑
│   │   ├── heroRingMeteorRenderer.ts  # 落地页首屏背景三环按需尺寸 Canvas 2D 流星绘制器（idle 异步分片）
│   │   ├── useHeroRingMeteors.ts  # 落地页首屏流星轻壳（idle 延后加载绘制器、调色板监听、resize 防抖）
│   │   ├── useHeroStatSequencer.ts  # 落地页首屏 6 枚亮点卡片编排轻壳（默认静音、15s 单次主题纯视觉预览后静息、完整演奏委派 @common/music 按需加载）
│   │   ├── useHomePanels.ts  # HomeView 面板互斥开关与响应式布局交互
│   │   ├── useHomePanelUrlSync.ts  # HomeView 壳层与 ui 压缩参数三阶段双向同步
│   │   ├── useLandingGithubAndVersion.ts  # 落地页 GitHub 开源指标、Star 趋势图降级与 README 版本号拉取/本地缓存
│   │   ├── useLandingObservers.ts  # 落地页数字滚动、入场动效、锚点 scroll spy 与视口断点监听
│   │   ├── useLazyModules.ts  # CesiumContainer / SidePanel 懒加载 + 重试逻辑（**重试必须复用同一静态字面量 specifier**：带 `?t=${Date.now()}` 的运行时变量 specifier 无法被 Vite 分析，dev 抛 Unknown variable dynamic import、prod 指向不存在路径；瞬态失败判据覆盖 Chromium/Firefox/Safari 三种措辞 + 150ms×n 退避）
│   │   ├── useRingPatternStyle.ts  # 轨道环旋转纹样 WebP 注入（文档级 `<style>` 承载相对 url()，绕开 scoped CSS 的 /assets/ 解析基准；Landing / 认证页共用，**单图源** `d-bg2_1.webp` 桌面与移动共用（原 PNG 与 webp 双图源已合并并转为无损 WebP），图源由 ASSET_BASE_URL 派生）
│   │   ├── useSpinBoost.ts  # 悬停加速：对已有 CSS 动画改 playbackRate，4× 起手、按停留时长线性递增（1.5/s、16× 封顶）、指数平滑跟随、页面隐藏归位；按动画名 `ring-spin` 过滤，解决「按钮与背景环是兄弟分支，CSS `:hover` 跨不过去」与「改 animation-duration 会跳帧」两个问题
│   │   ├── useViewTransitionNavigation.ts  # 跨页形变跳转：包 `document.startViewTransition` → `router.push` → `nextTick`（懒加载页必须等挂载，否则新快照是空白）；不支持 / reduced-motion / skip() 时降级为普通跳转
│   │   └── useRoutePrefetch.ts  # 注册页资源预取：落地页空闲时预取 `RegisterView` chunk、入口 pointerenter/focusin/touchstart 上补会话校验，并向过渡层暴露 `isRegisterRouteReady()`；解决的问题是「过渡回调里等 chunk / `/api/auth/me` 会冻结旧快照」导致的首次点击卡顿
│   └── data/
│       └── landingConfig.ts  # 落地页静态配置（语言/访客标签/核心功能/统计条/技术层/导航锚点）
├── assets/
│   ├── skeleton.css  # 骨架屏基元（.sk 底色/扫光 + 形态与宽度修饰符 + sk-stack/sk-card/sk-table 组合容器；颜色走 --shadow-rgb 随主题切换，prefers-reduced-motion 下降级为静态灰块）
│   ├── theme.css  # 全局主题令牌（含自托管思源宋体 @font-face + box-sizing 重置 + 移动端基线）
│   ├── tool-panel-theme.css  # 工具面板共享骨架（panel-* 头栏/白卡/字段/按钮族；从 BuildingFetchPanel 范式提炼，四面板共同消费，视觉零新增）
│   ├── toc-theme.css
│   ├── ui-panel-theme.css  # 通用 UI 面板模板（白色面板 + 品牌渐变横幅 + 经纬网格，全局面板观感基准）
│   ├── user-center-theme.css  # 用户中心共享原语（uc-* 前缀：卡片/指标条/设置行/分段导航/按钮/表格/输入组/状态胶囊/空态；缩小态与放大态共用一套版式，靠 @container uc-panel 切换档位；App.vue 全局引入）
│   ├── fonts/
│   │   └── noto-serif-sc-700.woff2  # 思源宋体 700 子集（122 字符，落地页标题用字；相对路径经 Vite 打包）
│   └── icons/
│       ├── route-arrow-drive.svg  # 路线方向指示：驾车流线胶囊双人字箭头（朝正北 0°）
│       ├── route-arrow-ride.svg  # 路线方向指示：骑行流线胶囊双人字箭头（朝正北 0°）
│       ├── route-arrow-walk.svg  # 路线方向指示：步行流线胶囊双人字箭头（朝正北 0°）
│       ├── route-tour-bus.svg  # 路线逐步演示：公交/轨交客车俯视矢量图标（朝正北 0°）
│       ├── route-tour-drive.svg  # 路线逐步演示：驾车汽车俯视矢量图标（朝正北 0°）
│       ├── route-tour-ride.svg  # 路线逐步演示：骑行俯视矢量图标（朝正北 0°）
│       └── route-tour-walk.svg  # 路线逐步演示：步行正向圆章矢量图标（不随航向旋转）
├── config/
│   ├── appVersion.ts  # 本地构建版本基线与远端/缓存版本比较，防止旧缓存反向覆盖
│   └── publicRuntime.ts  # 后端/瓦片代理基址单点派生（VITE_* → URL 拼接 helper，禁止硬编码域名）；另导出 dev-only 常量 DEV_ADMIN_HINT（import.meta.env.DEV 常量折叠，生产为 null）
├── constants/
│   └── index.ts  # 路由与守卫
├── data/
│   └── goldenSoupQuotes.ts
├── domains/
│   ├── cesium/
│   │   ├── index.ts  # 路由与守卫
│   │   ├── adapter/
│   │   │   ├── index.ts  # barrel export
│   │   │   └── CesiumAdapter.ts  # 三维地图引擎适配器实现（实现 IMapEngineAdapter 协议）
│   │   ├── components/
│   │   │   ├── CesiumAdvancedEffects.vue  # 高级视觉效果（高度雾/HBAO/移轴/大气）
│   │   │   ├── CesiumAdvancedEffects.ts  # 高级视觉效果实例层（高度雾/HBAO/移轴/大气）
│   │   │   ├── CesiumContainer.vue  # Cesium 容器（底图/地形 + URL 追踪 + 工具面板 + 拖拽导入；场景 Loading i18n；属性表改为注入 attrStore 复用 2D 组件）
│   │   │   ├── CesiumContainer.ts  # Cesium 容器实例层（引擎就绪、工具挂载、视图状态导出；向导入层注入 disableTerrain 回调，贴地异常时切回平面地形，V3.7.38）
│   │   │   ├── CesiumDataImportDialog.vue  # GLTF/GLB 模型放置坐标输入弹窗
│   │   │   ├── CesiumDataImportDialog.ts  # GLTF/GLB 模型放置坐标弹窗实例层（表单校验与提交）
│   │   │   ├── CesiumDrawMeasurePanel.vue  # 3D 绘制/测量面板（引擎感知：variant=draw 绘制工具+样式 / measure 测量工具；测量项开关、结果读数、记录、GeoJSON 导出；触屏档 pointer:coarse 目标≥40px）
│   │   │   ├── CesiumDrawMeasurePanel.ts  # 3D 绘制/测量面板实例层（工具激活、样式事件、测量记录）
│   │   │   ├── CesiumToolPanel.vue  # 统一控制面板（场景/数据/特效/风场/流体/漫游）
│   │   │   ├── CesiumToolPanel.ts  # 面板实例层（页签/折叠态持久化、WMS 枚举、图标映射、事件派发）
│   │   │   └── LilGuiControls.vue  # lil-gui 动态控件渲染器
│   │   │   └── LilGuiControls.ts  # lil-gui 渲染器实例层（签名重建 / 原地同步）
│   │   ├── composables/
│   │   │   ├── resourceBudget.ts  # Tileset/terrain 命名资源 profile；Cesium 1.146 cache 字节参数归一
│   │   │   ├── camera/
│   │   │   │   ├── blenderFrameCamera.ts  # Blender 风格（Numpad .）相机取景：紧凑包围球 + FOV/宽高比反推距离 + 保留 heading 智能俯仰（V3.7.42）
│   │   │   │   ├── useCesiumAttrViewExtentSync.ts  # 相机视域→属性表视图筛选范围（B4）
│   │   │   │   ├── useCesiumCameraEnhanced.ts  # 相机增强
│   │   │   │   └── useCesiumSceneActions.ts  # 场景动作
│   │   │   ├── compass/
│   │   │   │   └── useCesiumCompass.ts  # 3D 风水罗盘（贴地 polygon 材质、点选定位、宫位拾取与数据源登记）
│   │   │   ├── core/
│   │   │   │   ├── billboardReuseFix.ts  # SDK Billboard 复用兼容：新实体分配时清除标签残留宽高/偏移
│   │   │   │   ├── cesiumRuntime.ts  # Cesium 运行时加载（await ensureCesiumLoaded()）
│   │   │   │   ├── primitiveBoundingSphereFix.ts  # SDK Primitive.recomputeBoundingSpheres 判空补丁：跳过 undefined 实例边界球防停帧
│   │   │   │   ├── useCesiumBootstrap.ts  # Cesium Viewer 创建、地形底图挂载与销毁生命周期
│   │   │   │   ├── cesiumStorage.ts  # Cesium 状态持久化
│   │   │   │   ├── cesiumTimeSystem.ts  # 时间系统
│   │   │   │   ├── useCesiumInfoBoxTheme.ts  # InfoBox 主题化（向描述 iframe 注入白底深字样式，跟随 data-theme 切换）
│   │   │   │   └── useCesiumNavigation.ts  # 导航控件集成（罗盘/缩放）
│   │   │   ├── dataImport/
│   │   │   │   ├── cesiumImportResources.ts  # 单数据集暂存注册表、SDK 资源作用域与迟到对象补偿，提交后执行相机辅助动作
│   │   │   │   ├── cesiumImportHealth.ts  # 导入图层公开加载事件 → owner 健康聚合；删除/卸载注销订阅
│   │   │   │   ├── dataSourceDisplay.ts  # 显隐/透明度类型适配器（统一图层管理·句柄侧）
│   │   │   │   ├── buildingBatchGeometry.ts  # 大规模纯建筑面 GPU 合批几何构建（PolygonPipeline 耳切、孔洞与外法向、baseHeight/featureColor/featureIdx 缓冲、高度字段探测）
│   │   │   │   ├── buildingBatchPicking.ts  # 合批建筑 2D 空间网格 + 3D ECEF 射线棱柱求交 + HTML 转义瞬态 InfoBox 实体构造
│   │   │   │   ├── buildingBatchStyling.ts  # 合批建筑按用途（unique）/高度（class-breaks 5 级）自动主题色与逐栋 RGBA 顶点色计算
│   │   │   │   ├── buildingBatchTerrain.ts  # 合批建筑平原 + 丘陵真地形分批采样（≤6000 逐栋质心/大跨度四角，>6000 自适应网格双线性插值，陡坡裙边防悬空）
│   │   │   │   ├── extrudedBuildingBatch.ts  # 大规模纯建筑面 GPU 合批 Primitive 与 uniform 秒级拉伸（1 Draw Call、背面剔除、u_selectedFeatureIdx 瞬时高亮、逐栋地形与分类设色）
│   │   │   │   ├── vectorBatchGeometry.ts  # 通用静态矢量四层策略判定、点/线/面提取、共享 AttrLayerDataset 与 LayerShape 工具
│   │   │   │   ├── vectorBatchHelpers.ts  # 通用矢量 GPU 合批纯辅助工具（符号解析、色值/属性构建、度数数组、外接矩形与图集图像缓存）
│   │   │   │   ├── vectorPrimitiveBatch.ts  # 大规模点/线/面/混合 GPU 合批管线（PointPrimitive/Billboard/GroundPrimitive/GroundPolylinePrimitive 与异步就绪租约）
│   │   │   │   ├── vectorRenderPipeline.ts  # Cesium 矢量统一渲染路由（building-batch / vector-batch / entity 回退）
│   │   │   │   ├── vectorExtrusion.ts  # 三维矢量面图层高度拉伸字段检测与应用（height_m/height/h/elevation/altitude 及右键切换）
│   │   │   │   ├── vectorPreflight.ts  # 三维矢量内部数据规模预检（要素/顶点数硬拒绝、遮罩风险确认与自动拉伸安全阈值）
│   │   │   │   ├── display/  # 显隐/透明度拆出的实现分片
│   │   │   │   │   └── vectorColorScaling.ts  # 矢量颜色缩放内核（快照/默认色/动态属性包装）
│   │   │   │   ├── geoTiffUtils.ts  # GeoTIFF 工具函数
│   │   │   │   ├── rasterPreview.ts  # 三维影像预览像素预算、分窗读取与取消/进度
│   │   │   │   ├── dataSourceLifecycle.ts  # 数据源移除/清空（对象级宿主探测优先、type 分支兜底）
│   │   │   │   ├── dataSourceOps.ts  # 外部数据源注册/远程 GLB/定位/3D Tiles 贴地高度
│   │   │   │   ├── gltfReposition.ts  # GLTF 坐标弹窗与位置调整（失败回滚）
│   │   │   │   ├── rasterHeightMesh.ts  # 单波段 GeoTIFF → 高程网格
│   │   │   │   ├── rasterNoData.ts  # 栅格背景透明（三维侧）：按 NoData 重渲 canvas 并换 SingleTileImageryProvider（三波段同值判背景）
│   │   │   │   ├── useCesiumCrsRedeclare.ts  # 三维图层「重设源坐标系」：把快照原始数值按新 CRS 重新解释，重建走 loadGeoJSON 以复用贴地/拔高/样式链路（三维侧仅 GeoJSON 留存快照）
│   │   │   │   ├── useCesiumDataImport.ts  # 数据导入主逻辑（移除/清空走对象级宿主探测卸载 detachEntityFromScene，防 type 错配静默残留；捕获 applyOnImport 结果，贴地失败/3D Tiles 高度异常 0 m 时经 disableTerrain 关闭真实地形并 message 警告，V3.7.38）
│   │   │   │   ├── useCesiumDataOpsHandlers.ts  # 数据操作事件转发层（面板/拖拽/GLTF 弹窗 → dataImport，自容器抽离）
│   │   │   │   └── loaders/
│   │   │   │       ├── czmlLoader.ts  # CZML 时序数据加载器
│   │   │   │       ├── geojsonLoader.ts  # GeoJSON 流式加载器
│   │   │   │       ├── geotiffLoader.ts  # GeoTIFF 影像加载器
│   │   │   │       ├── gltfLoader.ts  # GLTF/GLB 三维模型加载器
│   │   │   │       ├── modelResource.ts  # 实例 Resource 根下载字节进度、取消与相对资源基址保留
│   │   │   │       ├── kmlLoader.ts  # KML/KMZ 格式加载器（默认表达显式关闭标注，避免大批量要素逐标签编译）
│   │   │   │       ├── shpLoader.ts  # Shapefile 格式加载器
│   │   │   │       ├── tilesetLoader.ts  # 3D Tiles 数据集加载器（ZIP/目录/本地 tileset.json；识别 asset.extras.georef 保留原始材质并记 georeferenced 锁定地理坐标，V3.7.38）
│   │   │   │       │   └── tileset/  # 3D Tiles 加载分层
│   │   │   │       │       ├── tilesetMaterial.ts  # 材质模式（白模/高度伪色/自定义 shader，MATERIAL_MODES+applyTilesetMaterial）
│   │   │   │       │       ├── tilesetPath.ts  # 路径与目录递归工具（相对路径/Blob URL 重写/层级推断）
│   │   │   │       │       ├── tilesetLeafSampling.ts  # 瓦片树叶子包围盒基底采样与面积加权分位数计算
│   │   │   │       │       ├── tilesetSampleLoaders.ts  # 内置与 Cesium Ion 样例 3D Tiles 数据集加载器
│   │   │   │       │       ├── tilesetTerrainConform.ts  # 逐顶点地形贴合（ENU 高程网格 → R32F 位移纹理 → CustomShader 顶点位移，刚性配准无解时的兜底）
│   │   │   │       │       └── tilesetTerrainFit.ts  # 地形自适应（贴地 3.0：足迹探测 + 分位数整体配准 + 残差/覆盖率保护 + 逐顶点贴合兜底，fit/refit 契约；isGeoreferencedTileset 识别回注产物后跳过配准/重贴，V3.7.38）

│   │   │   │       └── utils.ts  # 加载器共享工具函数（flyTo/clamp/blobUrl + 数据源句柄对象级宿主探测卸载 detachEntityFromScene）
│   │   │   ├── interaction/
│   │   │   │   ├── cameraRefreshScheduler.ts  # 相机派生 UI 事件合并、频率限制与清理
│   │   │   │   ├── useCesiumSceneFacade.ts  # Cesium 场景外观协调（渲染/图层/视角导出统一门面；文件/TOC 图层拖放与跨引擎导入落点）
│   │   │   │   ├── useCesiumBatchPicking.ts  # GPU 合批图层（buildingBatch / vectorBatch）统一点击拾取、高亮同步、双击定位与瞬态 InfoBox
│   │   │   │   ├── useCesiumInteractions.ts  # 交互管理
│   │   │   │   └── useCesiumRenderMode.ts  # 按需渲染计数器管理器（requestRenderMode，总开关一行可回退）
│   │   │   ├── layers/
│   │   │   │   ├── layerUtils.ts  # 图层工具函数/常量
│   │   │   │   ├── useCesiumLayerAdapter.ts  # Cesium 宿主图层适配器（叠加层/矢量/3D Tiles 与 Agent 对接；exportTo2D 保真 GeoJSON/GeoTIFF 投递二维）
│   │   │   │   ├── useCesiumBasemapSwitcher.ts  # 底图熔断/降级切换
│   │   │   │   ├── useCesiumLayers.ts  # 底图/地形/叠加层编排
│   │   │   │   ├── imageryProviderBuilders.ts  # Cesium 底图/WMS/ArcGIS/XYZ ImageryProvider 与 ViewModel 构建器
│   │   ├── layers/
│   │   │   ├── arcgisIdentify.ts  # ArcGIS identify 查询适配
│   │   │   ├── customIonLayer.ts  # 自定义 Ion 资源图层管理
│   │   │   ├── i3sWebMercator.ts  # I3S WebMercator 适配
│   │   │   ├── overlayTilesets.ts  # 叠加 3D Tiles 管理
│   │   │   ├── tdtOverlays.ts  # 天地图叠加层
│   │   │   └── terrainManager.ts  # 地形管理器
│   │   │   │   └── useCesiumUrlTracking.ts  # URL 追踪
│   │   │   ├── models/
│   │   │   │   └── useCesiumModelManager.ts  # 3D 模型管理
│   │   │   ├── scene/
│   │   │   │   ├── cesiumAtmosphere.ts  # 大气渲染
│   │   │   │   ├── useCesiumAtmosphereAndHud.ts  # 3D 大气光学开关与相机 HUD 读数同步
│   │   │   │   ├── useCesiumEffectsChart.ts  # 场景特效性能图表采样与 ECharts 生命周期
│   │   │   │   └── useCesiumCreditHider.ts  # 版权信息隐藏
│   │   │   ├── terrain/
│   │   │   │   ├── sourcePlacementSnapshot.ts  # Entity 原始贴地 Property/缺省状态 WeakMap 快照与批次让帧工具
│   │   │   │   ├── groundPlacementCapabilities.ts  # 贴地能力**单一事实来源**（GROUND_MODE/REASON 含 georeferenced + 能力表 + getGroundCapability + VECTOR_SOURCE_LOAD_OPTIONS；加载保留源高程）
│   │   │   │   ├── groundPlacementRegistry.ts  # 类型 → 策略注册表（策略只提供行为，能力从能力表取；findMissingStrategies 供启动自检）
│   │   │   │   ├── groundPlacementService.ts  # 贴地统一门面（applyOnImport/fit/async reset/reapply；切地形跨层让帧；georeferenced 记录跳过自动贴地/重贴/补做，V3.7.38）
│   │   │   │   ├── importTerrainFallback.ts  # 导入贴地失败/高度异常为 0 判定纯函数（非良性 GROUND_REASON、矢量 clamped=0、3D Tiles 高度≈0 m；排除 glTF offset 0 与 georeferenced 跳过，V3.7.38）
│   │   │   │   ├── terrainReadiness.ts  # 地形就绪判定与补做队列（唯一 isTerrainEnabled 调用点；地形未就绪时贴地请求按 recordId 去重入队）
│   │   │   │   ├── strategies/
│   │   │   │   │   ├── vectorGroundStrategy.ts  # 矢量贴地策略（geojson/kml/kmz/czml/shp/wayline：实体级 clamp + 恢复原始高程；detail 记录 clamped/total/dynamic，V3.7.38）
│   │   │   │   │   ├── tilesetGroundStrategy.ts  # 3D Tiles 贴地策略（基底采样配准 + modelMatrix 复位 + 基座海拔滑杆，只编排不重写内部实现；georeferenced 记录返回 GEOREFERENCED 拒绝配准，V3.7.38）
│   │   │   │   │   └── modelGroundStrategy.ts  # glTF 贴地策略（RELATIVE_TO_GROUND + 高程偏移，修正原点在几何中心的半截入土）
│   │   │   │   ├── terrainClampService.ts  # 矢量/实体级贴地原语（clampEntityToGround / clampDataSourceToGround；仅供 vector 策略与 readiness 调用）
│   │   │   │   ├── terrainSampling.ts  # 地形高度采样统一网关（mostDetailed 优先 + 层级阶梯防御降级）
│   │   │   │   └── useCesiumHeightSampler.ts  # 高度采样增强器（缓存/批量/进度，内部走采样网关）
│   │   │   └── toolModules/
│   │   │       ├── atmosphereModule.ts  # 大气模块（晨昏/雾/HBAO/移轴+Tellux）
│   │   │       ├── cloudModule.ts  # 体积云模块（性能预设+参数控件）
│   │   │       ├── controlsUtils.ts  # 控件工具函数（toFiniteNumberOrNull）
│   │   │       ├── fluidModule.ts  # 流体模块（洪水模拟+水位动画）
│   │   │       ├── playerModule.ts  # 人物漫游模块（WASD移动+碰撞检测）
│   │   │       ├── planarRouteModule.ts  # 面状航线模块（lil-gui 声明式控件+动作，读 planarConfig 响应式单例）
│   │   │       ├── routeFlyModule.ts  # 路线漫游模块（手绘贴地线路+第一/第三人称相机漫游卡片）
│   │   │       ├── sceneModule.ts  # 场景导航模块（相机飞行+演示数据）
│   │   │       ├── shallowWaterModule.ts  # 热带浅水模块（三渲二水体+闪电）
│   │   │       ├── advancedControllers.ts  # 分析/面状航线/路线漫游控制器（懒加载 chunk + 动作分发）
│   │   │       ├── fxState.ts  # 特效与仿真参数状态（大气/云/流体/浅水/人物漫游 + 云↔地面大气互斥）
│   │   │       └── useCesiumToolModules.ts  # 装配层：面板开关 + 模块清单 + 动作/控件路由
│   │   │   ├── draw/
│   │   │       ├── drawEntityFactory.ts  # 绘制成品与测量标注实体构建器（TS：DrawPayload/StyledDescriptor/DrawHandle/MeasureOptions 接口，DrawStyleParams 复用 store 类型；面类 classificationType=TERRAIN + 贴地描边、测高距三线语义配色、方位角箭头+正北虚线；标注锚点：面积重心/线末端/垂线中点/箭头尖端；样式回放跳过语义色类型；baseAlpha 有限性兜底防 NaN 透明度整层不可见）
│   │   │       ├── drawMeasureSpec.ts  # 绘制/测量类型元数据（TS：DrawType/MeasureType/ShapeType/InteractionModel/TypeMeta；DRAW_TYPES/MEASURE_TYPES、三态交互模型 multi|anchor|two-point|single、MIN_POINTS、CircleOutline→Circle 别名、**EDITABLE_TYPES 可编辑判据唯一事实来源**，管理器与 TOC 能力位共用）
│   │   │       ├── scenePicker.ts  # 场景取点工具（pickEarthPoint 两级取点链 pickPosition→pickEllipsoid 兜底 + Cartesian3↔经纬度换算；绘制/测量与路线选点共用）
│   │   │       ├── drawMeasureCalc.ts  # 绘制测量读数计算层（测地线/测面/测高距/方位角载荷组装，Cesium 与测量开关工厂注入）
│   │   │       ├── drawHandleRegistry.ts  # 绘制与测量实体句柄构建、动态预览与 TOC 注册辅助
│   │   │       └── useCesiumDrawMeasure.ts  # 绘制/测量管理器（三态交互状态机：逐点/锚点两点/两点即完成；9 类型 Point/LineString/Polygon/Rectangle/Circle/MeasureDistance/MeasureArea/MeasureHeight/MeasureAzimuth；测距 EllipsoidGeodesic、测面 ENU shoelace、矩形/圆/方位角走 drawGeometry；测量开关实时重算标注；cancelActive 同步摘除预览 Label 防泄漏，removeHandle 带 contains 回执强校验）

│   │   │       ├── cesiumRoutePlan.ts  # 路线规划结构类型与业务实体描述构建（Cesium 域内本地声明，禁 import @ol；样式由统一 StyleDocument 编译）
│   │   │       └── useCesiumRouteRendering.ts  # 路线规划渲染（业务实体 + PropertyBag 注册 route 档案并交 cesiumPresentationBridge 统一编译；临时步骤高亮与起终点选点）
│   │   ├── constants/
│   │   │   └── basemapProviderFactory.ts  # Cesium ImageryProvider 工厂
│   │   ├── layers/
│   │   │   └── toc-adapters/
│   │   │       ├── cesiumAttrDataset.ts  # Cesium 实体集合 → attrStore 数据集（复用 2D AttributeTable；列取并集、字段类型采样推断、逐实体 extent 供视图筛选，5000 行上限）
│   │   │       ├── cesiumTocActions.ts  # cesium: 前缀动作直调元数据店（solo/label/copy/export/批量 全支持；未识别动作 return false 交回通用分发器——历史上 default:true 会吞掉样式页签等新动作）
│   │   │       └── registerCesiumTreePort.ts  # Cesium TOC 端口注册（图层树 ↔ 引擎树桥接）
│   │   ├── services/
│   │   │   ├── portrayal/  # Cesium 表达编译、标签布局、项目编解码与模板实景预览
│   │   │   │   ├── cesiumDrawSnapshot.ts  # 绘制与测量快照导出/恢复
│   │   │   │   ├── cesiumEntityCompiler.ts  # Entity 表达编译器（派生描边、动态属性保护、图层级标注兜底与关闭态零标签省略）
│   │   │   │   ├── cesiumEntitySnapshot.ts  # Entity 源图形快照、便携符号提取、材质克隆/恢复与 SVG 矢量图元生成辅助
│   │   │   │   ├── cesiumLabelLayout.ts  # 三维视口标签预算与屏幕避让（关闭/隐藏/超额前置拒绝；排序/静态锚点缓存（动态 position 不入缓存）与视口经纬度快速拒绝）
│   │   │   │   ├── cesiumLabelStyle.ts  # LabelSpec → Cesium LabelGraphics 编译
│   │   │   │   ├── cesiumLayerLabel.ts  # 无业务要素的模型/影像/在线服务单锚点标签，空间锚点与 owner 生命周期联动
│   │   │   │   ├── cesiumMaterialPool.ts  # 静态材质模板有界池与独立克隆（避免透明度互相污染）
│   │   │   │   ├── cesiumPortrayalGeometry.ts  # 三维标签锚点与多边形环提取
│   │   │   │   ├── cesiumPresentationBridge.ts  # Cesium 数据源/绘制/路线统一表达端口桥接
│   │   │   │   ├── cesiumProjectCodec.ts  # Cesium 项目几何/CZML 快照编解码
│   │   │   │   └── cesiumTemplateShowcase.ts  # Cesium 1.146 9+4 制图模板实景渲染与 TOC 注册
│   │   │   └── cesiumRemoteServiceAdapter.ts  # 在线服务注册表 → Cesium ImageryLayer 渲染适配器（WMS/WMTS/XYZ/ArcGIS；WMTS 每子层独立 Provider 与 TOC 层序同步）
│   │   ├── modules/
│   │   │   ├── analysis/
│   │   │   │   ├── analysisMath.ts  # 共享纯函数：拾取兜底/大圆推算/扇形顶点（零 turf 依赖）
│   │   │   │   ├── analysisModule.ts  # 声明式 GUI 控件定义（vis*/limit* 前缀 + 按钮动作）
│   │   │   │   ├── heightLimitAnalysis.ts  # 限高分析器（ClassificationPrimitive 超限染色 + 截面框 + 自动框选/手绘）
│   │   │   │   ├── index.ts  # 路由与守卫
│   │   │   │   └── visibilityAnalysis.ts  # 通视分析器（pickFromRay 逐角度射线，可见/遮挡分色）
│   │   │   ├── cloud/
│   │   │   │   ├── assetConfig.ts  # public/cloud-atmosphere 路径 + 默认参数
│   │   │   │   ├── cloudParamsApply.ts  # 面板参数 → pipeline.params 映射（含性能标量键）
│   │   │   │   ├── cloudQualityPresets.ts  # 三档性能预设（V3.7.35 分层观感 + 像素预算/自适应/太阳积分长度）
│   │   │   │   ├── cloudRenderBudget.ts  # 云帧预算（像素预算上限 + 帧间隔自适应，抑制高 DPR 像素爆炸）
│   │   │   │   ├── index.ts  # 路由与守卫
│   │   │   │   ├── setupCloudIntegration.ts  # Vue 桥接：懒加载/销毁 + LensFlare 懒创建 + watch 帧级(RAF)合并（不接管原生天空）
│   │   │   │   └── lib/
│   │   │   │       ├── assetFetch.ts  # 带进度/取消信号的资源拉取（统一接入全局 loading 遮罩）
│   │   │   │       ├── assetPaths.ts  # 静态资源 URL 常量
│   │   │   │       ├── cloudBsmBlit.ts  # BSM 共享纹理 blit 与资源签名比较辅助
│   │   │   │       ├── cloudDebugGui.ts  # 可选 dat.gui 体积云调试面板挂载
│   │   │   │       ├── cloudPipelineUniforms.ts  # 体积云 scratch 池与 PostProcessStage uniform map 构建
│   │   │   │       ├── CloudShadowFrag.glsl.ts  # BSM 着色器内联
│   │   │   │       ├── CloudShadowPass.ts  # Beer Shadow Map 级联（偏移阈值/太阳基缓存驱动刷新 + 发布矩阵快照 + 颜色图集双缓冲 + GL 状态隔离）
│   │   │   │       ├── cloudTaaHistory.ts  # TAA 历史帧纹理管理、PBO 回读与 prevVP 更新
│   │   │   │       ├── cloudTextureLoader.ts  # 体积云 2D/3D 纹理加载与片元着色器拼装
│   │   │   │       ├── pipelineParams.ts  # 体积云默认参数、预设合并与 ShadowPass 参数装配
│   │   │   │       ├── shadowCascadeMath.ts  # CSM 级联分割、光源空间 bbox 与 texel snap 计算
│   │   │   │       ├── shadowMath.ts  # 阴影矩阵数学工具（lookAt/ortho/multiply/invert/lerp4 等）
│   │   │   │       ├── shadowGlState.ts  # 与 Cesium 共享 WebGL2 上下文时的 VAO/纹理/光栅状态隔离
│   │   │   │       ├── shadowPassUniforms.ts  # ShadowPass uniform 与纹理单元绑定
│   │   │   │       ├── createCloudAtmosphere.ts  # 一行创建入口
│   │   │   │       ├── getCesium.ts  # 全局 Cesium 引用桥接
│   │   │   │       ├── index.ts  # 路由与守卫
│   │   │   │       ├── loadBinThreeGeospatial.ts
│   │   │   │       ├── shaderLoader.ts  # 着色器加载器（bundle 优先 + fetch 回退）
│   │   │   │       ├── ShadowResolvePass.ts  # BSM 时域 resolve（cascade tile 边界钳制 + 大运动 history reset + 持久 VBO/location 复用）
│   │   │   │       ├── ThreeGeospatialPipeline.ts
│   │   │   │       │   ├── cloudFragmentShader.ts  # 体积云片元着色器源码
│   │   │   │       │   ├── cloudGroundShadowShader.ts  # 仅地面云影片元着色器（shadowOnly，不接管天空/空中透视）
│   │   │   │       │   ├── cloudReconstructionShader.ts  # 低分辨率 raymarch → 全分辨率合成（深度感知重建）
│   │   │   │       ├── AtmosphereFromThreeGeospatial/
│   │   │   │       │   ├── AerialPerspectiveEffect.ts  # 空中透视（shadowOnly 仅 BSM 地面云影；保留几何像素散射路径）
│   │   │   │       │   ├── AtmosphereForClouds.ts  # 云专用大气接口
│   │   │   │       │   ├── AtmosphereParameters.ts  # 大气物理参数
│   │   │   │       │   ├── AtmospherePostProcess.ts  # 大气后处理（createStage:false 仅加载 Bruneton LUT 供云光照；可选自定义天空 stage）
│   │   │   │       │   ├── atmosphereShaders.ts  # 大气着色器源码拼装
│   │   │   │       │   ├── atmosphereShader.ts  # 大气着色器源码（单文件版）
│   │   │   │       │   ├── LensFlareBloomStage.ts  # 镜头光晕 + Bloom
│   │   │   │       │   ├── PrecomputedTexturesLoader.ts
│   │   │   │       │   └── Shaders/
│   │   │   │       │       ├── aerialPerspectiveEffect.frag
│   │   │   │       │       ├── sky.glsl
│   │   │   │       │       └── bruneton/
│   │   │   │       │           ├── common.glsl
│   │   │   │       │           ├── definitions.glsl
│   │   │   │       │           └── runtime.glsl
│   │   │   │       └── shaders/
│   │   │   │           └── bundledShaders.ts  # 内联 shader bundle（运行时唯一真源；由 bundle-shaders.mjs 从 Shaders/ 生成，vite.config 求值期自动再生，CI 有 --check 门禁）
│   │   │   ├── fluid-simulation/
│   │   │   │   ├── fluidShaders.ts  # 流体着色器源码拼装
│   │   │   │   ├── fluidRuntime.ts  # WebGL 流体渲染引擎
│   │   │   │   ├── fluid/fluidRenderPrimitives.ts  # WebGL 自定义绘制/计算图元、帧缓冲与高度图着色器派生
│   │   │   │   ├── terrainHeightMapSampler.ts  # 基于 Cesium 地形采样生成流体高度场矩阵
│   │   │   │   ├── FluidSimulationPanel.vue  # 流体控制面板（高度请求 Loading i18n）
│   │   │   │   └── FluidSimulationPanel.ts  # 流体控制面板实例层（高度请求 Loading i18n）
│   │   │   ├── planar-route/
│   │   │   │   ├── planarRouteController.ts  # 无头运行时控制器（起飞点拾取/测区交互/航线规划/KMZ 导入导出/状态上报，面板直驱）
│   │   │   │   ├── global.d.ts  # window.mainViewer / miniViewer 全局类型声明
│   │   │   │   ├── composables/
│   │   │   │   │   ├── useCesiumRenderer.ts  # 航线预览渲染器（飞行路径实体 + 版本失效控制）
│   │   │   │   │   ├── useKmzImport.ts  # KMZ 导入（解析回填测区/航线/起飞点，useMessage 提示）
│   │   │   │   │   ├── useLineAngle.ts  # 主航线角度交互（滑块 + 方向指示器）
│   │   │   │   │   ├── usePolygonAreaEditor.ts  # 测区多边形面积编辑（顶点拖拽/面积重算）
│   │   │   │   │   └── useRouteCalc.ts  # 航线时长/高度/首航点/拍照数纯函数
│   │   │   │   ├── config/
│   │   │   │   │   ├── cameraConfig.ts  # 相机/画幅参数（M3TD 广角视场角）
│   │   │   │   │   └── planarConfig.ts  # 模块级响应式配置单例（纯数据，顶层禁触 Cesium）
│   │   │   │   ├── img/
│   │   │   │   │   └── start_point.svg  # 起飞点鼠标光标 / 实体图标
│   │   │   │   ├── utils/
│   │   │   │   │   ├── comm.ts  # 通用工具（深拷贝/防抖/序号图标/Blob 下载等）
│   │   │   │   │   ├── drawPolygon.ts  # 测区多边形绘制（顶点拖拽/自相交提示浮层/Esc 重绘）
│   │   │   │   │   ├── lineAngleIndicator.ts  # 航线方向指示器实体
│   │   │   │   │   ├── obliqueRoute.ts  # 五向倾斜航线规划
│   │   │   │   │   ├── kmz/  # DJI KMZ 文档构建分层
│   │   │   │   │   │   ├── document.ts  # KML/WPML 文档构建（任务配置/动作组/样式/序列化）
│   │   │   │   │   │   ├── routeData.ts  # 选项校验、航点与范围计算、朝向与数值格式化
│   │   │   │   │   │   ├── types.ts  # 对外类型 + 内部数据结构
│   │   │   │   │   │   └── xml.ts  # KML/WPML XML 节点构建原语
│   │   │   │   │   ├── planarKmzExport.ts  # KMZ 导出入口（jszip 打包 wpmz/）
│   │   │   │   │   ├── planarKmzImport.ts  # KMZ 解析（WPML 解包）
│   │   │   │   │   ├── planarLine.ts  # 航线实体构建（弓字形折线 + 专用 handler 起飞点拾取）
│   │   │   │   │   ├── planarRouteKmzIO.ts  # 航线 KMZ 读写编排（面板侧入口）
│   │   │   │   │   ├── planarRoutePlanner.ts  # 航线规划纯计算（正射/倾斜航线生成）
│   │   │   │   │   ├── planarControllerSetup.ts  # 面状航线子处理器装配与数值参数应用辅助
│   │   │   │   │   ├── planarRouteTurn.ts  # 转弯圆角处理（预览）
│   │   │   │   │   ├── planarTerrain.ts  # 地形采样（AGL 仿地 + 最大地形高度）
│   │   │   │   │   ├── wayLine/  # 航线规划算法分层
│   │   │   │   │   │   ├── geometry.ts  # 几何原语（相交/面积/旋转还原/点积叉积/距离）
│   │   │   │   │   │   ├── path.ts  # 单角度方案、区间串接、区内最短路（Dijkstra）
│   │   │   │   │   │   ├── scan.ts  # 相机间距、候选角、扫描行与区间排序
│   │   │   │   │   │   └── types.ts  # 航线共享常量与类型（打破 wayLine ↔ wayLineCalc 环）
│   │   │   │   │   └── wayLineCalc.ts  # 规划入口（类型 + calculatePlanarRoute）
│   │   │   ├── player-controller/
│   │   │   │   ├── dynamicObject.ts  # 动态物体
│   │   │   │   ├── index.ts  # 路由与守卫
│   │   │   │   ├── NavGuideHUD.vue  # 漫游导航 HUD（方向箭头+距离）
│   │   │   │   ├── NavGuideHUD.ts  # 漫游导航 HUD 实例层（方位角箭头与目标距离实时计算）
│   │   │   │   ├── NavTargetPicker.vue  # 导航目标选择器
│   │   │   │   ├── NavTargetPicker.ts  # 导航目标选择器实例层（预设目标切换与地图选点）
│   │   │   │   ├── playerController.ts  # 核心控制器类
│   │   │   │   ├── playerDefaults.ts  # 默认配置
│   │   │   │   ├── PlayerGuidePanel.vue  # 键位说明面板
│   │   │   │   ├── PlayerGuidePanel.ts  # 键位说明面板实例层（展开收起与按键映射展示）
│   │   │   │   ├── types.ts  # 类型定义
│   │   │   │   ├── usePlayerController.ts  # Vue composable（启停/状态/地形碰撞）
│   │   │   │   ├── systems/
│   │   │   │   │   ├── AnimationSystem.ts  # 动画状态机（crossfade + 跳跃超时）
│   │   │   │   │   ├── CameraSystem.ts  # 相机系统（弹簧平滑 + 避障 + 越肩过渡）
│   │   │   │   │   ├── DebugColliderSystem.ts  # 物理碰撞体调试可视化
│   │   │   │   │   ├── InputSystem.ts  # 键鼠输入管理
│   │   │   │   │   ├── physicsDebugGeometry.ts  # 调试几何构建（碰撞体线框）
│   │   │   │   │   └── PhysicsSystem.ts  # Rapier 物理碰撞
│   │   │   │   └── utils/
│   │   │   │       ├── frame.ts  # ECEF/ENU/Rapier 坐标变换
│   │   │   │       ├── gltfGeometry.ts  # glTF 几何提取
│   │   │   │       ├── math.ts  # lerp + smoothDamp 平滑阻尼
│   │   │   │       ├── mobileControls.ts  # 移动端触控
│   │   │   │       ├── playerModelLoader.ts  # 玩家 glTF 模型加载、包围盒归一化缩放与头部世界坐标解算
│   │   │   │       └── terrainHelper.ts  # 地形 provider 检测
│   │   │   ├── route-fly/
│   │   │   │   ├── firstPersonFlyController.ts  # 路线漫游无头控制器（手绘贴地线路/表面三级采样/CZML 时间轴/camera.lookAt 第一·第三人称跟随）
│   │   │   │   ├── routeFlyTimelineAndIo.ts  # 路线漫游三级高程采样、CZML 时间轴构建、相机跟随与路线导入导出
│   │   │   │   └── routeSerialize.ts  # 路线数据序列化（导入/导出与本地持久化）
│   │   │   ├── shallow-water/
│   │   │   │   ├── ShallowWaterOverlay.vue  # 叠加层组件
│   │   │   │   ├── ShallowWaterOverlay.ts  # 热带浅水叠加层实例层（Three.js 渲染画布挂载与销毁）
│   │   │   │   ├── lightning.ts  # 闪电子系统（随机闪络几何 + 曝光脉冲）
│   │   │   │   ├── composables/
│   │   │   │   │   └── useShallowWater.ts  # 热带浅水场景生命周期（Three.js）
│   │   │   │   ├── shaders/
│   │   │   │   │   ├── caustics.glsl.ts  # 焦散着色器
│   │   │   │   │   ├── clouds.glsl.ts  # 云着色器
│   │   │   │   │   └── waterSurface.glsl.ts  # 水面着色器
│   │   │   │   └── utils/
│   │   │   │       └── textures.ts
│   │   │   └── wind/
│   │   │       ├── index.d.ts  # WindLayer 类型声明
│   │   │       ├── index.mjs  # WindLayer 核心（ComputeCommand 管线；监听引用缓存 + percentageChanged 快照恢复）
│   │   │       ├── useCesiumWind.ts  # Vue composable
│   │   │       ├── Wind2D.ts  # 2D 风场封装层（粒子数 clamp）
│   │   │       └── windModule.ts  # 面板控件定义
│   │   ├── providers/
│   │   │   └── terrain/
│   │   │       ├── ArcGISTerrainProvider.ts  # ArcGIS 地形（LERC Worker 解码 + availability 增强，硬顶 L12）
│   │   │       ├── decodeWorkerPool.ts  # 通用解码 Worker 池（LERC/天地图共用：Transferable + 失效回退）
│   │   │       ├── geoTerrainDecode.worker.ts  # 天地图瓦片解码 Worker（pako inflate + 高程编码）
│   │   │       ├── GeoTerrainProvider.ts  # 天地图地形（inflate+编码下放 Worker，失败回退主线程）
│   │   │       └── lercDecode.worker.ts  # LERC 瓦片解码 Worker（主线程卡顿修复）
│   │   ├── stores/
│   │   │   ├── cesiumLayerNodeBuilder.ts  # Cesium 元数据 → TOC 树节点映射（TYPE_LABELS 含 draw/route；sourceType = cesium-draw / cesium-route / cesium-data；矢量类开放 style/label/copyCoordinates/exportLayerData（含 KML）+ soloEvent，贴合地形/恢复高程由 groundPlacementCapabilities 能力表驱动，**编辑要素判据读 drawMeasureSpec.EDITABLE_TYPES + record.shapeType**；坐标系/AOI 显式关闭）
│   │   │   ├── cesiumLayers.ts  # Cesium 三维数据元数据店（OPACITY_SUPPORTED_TYPES 含 draw；MANAGED_CATEGORIES = {'draw','route'} 免于 loadedDataSources 清除；setStyle/setLabelVisible/solo/copyCoordinates/exportData/fitToTerrain/resetTerrainFit/requestAttributeTable/editFeature；record 增加 labelVisible/style/shapeType 留痕，registerDrawing 可携带具体几何类型）
│   │   │   ├── cesiumLayerSync.ts  # Cesium 导入图层元数据差量同步纯函数（reconcileImportedRecords）
│   │   │   ├── cesiumLayerTypes.ts  # Cesium 图层元数据契约类型与类型能力白名单判据（R2-W3 拆分）
│   │   │   └── useDrawMeasureStore.ts  # 3D 绘制/测量面板↔引擎共享状态（measureOptions/style/activeType/drawing/lastResult/records；只存可序列化数据，禁止 Cartesian3/Entity 入店）
│   │   ├── utils/
│   │   │   ├── browserIo.ts  # 浏览器侧文本剪贴与文件落盘（copyTextToClipboard 含非安全上下文 textarea 兜底 / downloadTextFile / sanitizeFileName；绘制面板与 TOC 坐标导出共用）
│   │   │   ├── cesiumRasterExport.ts  # Cesium 三维 GeoTIFF 图层无损导出薄封装（委托 common/layer-tree/actions/rasterExportService）
│   │   │   ├── cesiumLayerSerialization.ts  # billboard 点、多层内洞/岛保真导出； Cesium 实体 → 坐标序列化（TS：LayerShape/SerializeMeta/SerializeOptions/SerializedExport/PropertyTable；point/polyline/polygon/rectangle 反解，动态属性按当前时刻取值；输出 GeoJSON FeatureCollection / CSV / TXT / KML 2.2；跨引擎可保留来源 Feature id 并剔除导出元信息，并提取属性表数据供 TOC「复制坐标」「导出坐标」「属性表」使用）
│   │   │   ├── drawGeometry.ts  # 绘制/测量纯几何（面积/周长/矩形跨度/圆环/方位角/重心/地面距离；零 Cesium 依赖，便于 tsc 与单测）
│   │   │   ├── echartsFxRuntime.ts  # Cesium 图表运行时
│   │   │   ├── moduleResourceLoader.ts  # 三维功能模块共享加载遮罩会话与流式字节下载工具（复用云 assetFetch；支持实时字节/进度条/阶段切换/可取消、Blob URL 管理、同 owner 新会话接管旧会话不关遮罩）
│   │   │   └── viewerGuard.ts  # 共享 Cesium Viewer 存活守卫（isViewerAlive；兼容无 isDestroyed 的轻量单测 mock）
│   │   └── vendors/
│   │       └── cesium-navigation/
│   │           ├── CesiumNavigation.ts  # 模块入口
│   │           ├── core/
│   │           │   ├── createFragmentFromTemplate.ts
│   │           │   ├── loadView.ts
│   │           │   └── Utils.ts
│   │           ├── styles/
│   │           │   └── cesium-navigation.css
│   │           ├── svgPaths/
│   │           │   ├── svgCompassGyro.ts
│   │           │   ├── svgCompassOuterRing.ts
│   │           │   ├── svgCompassRotationMarker.ts
│   │           │   └── svgReset.ts
│   │           └── viewModels/
│   │               ├── DistanceLegendViewModel.ts
│   │               ├── NavigationControl.ts
│   │               ├── NavigationViewModel.ts
│   │               ├── ResetViewNavigationControl.ts
│   │               ├── UserInterfaceControl.ts
│   │               └── ZoomNavigationControl.ts
│   ├── common/
│   │   ├── index.ts  # 路由与守卫
│   │   ├── attribute/
│   │   │   ├── useLayerMetadataNormalization.ts  # 公共入口（normalizeHtmlAttributes + feature 工厂）
│   │   │   ├── featureRecords.ts  # 稳定 ID、原始属性抽取、字段配置、单条记录统计
│   │   │   ├── geometry.ts  # 3857 反算、几何类型/范围、要素代表经纬度（禁止 import ol）
│   │   │   ├── htmlAttributes.ts  # 富文本属性（table/dl）解析 + 脚本清洗 + <Null> 归一
│   │   │   ├── layerSnapshot.ts  # 图层元数据补齐 + 属性快照聚合
│   │   │   └── valueUtils.ts  # 克隆/纯对象判定/值类型推断/类型计数/嵌套扁平化
│   │   │   └── stores/
│   │   │       ├── attrStoreHelpers.ts  # 属性表纯计算层（类型/几何范围/签名/字段配置/行构建）
│   │   │       └── useAttrStore.ts  # 属性表状态（跨引擎共享：2D / 3D 共用同一份数据）
│   │   ├── app/
│   │   │   ├── useLocale.ts
│   │   │   ├── useAppVersionCheck.ts  # 前端 bundle 版本 vs 后端 /api/config/public 版本分段比对，旧标签页提醒刷新（只提醒一次、失败静默）
│   │   │   ├── visitorStats.ts  # 51.la 访客数据（第三方口径）的纯函数：接口地址 + fetchVisitorStats()（返回 { metrics, updatedAt }，8s 超时、失败返回 null）+ formatVisitorNumber()（千分位/过亿降级）+ formatUpdatedAt()（ISO → 访客本地时区 MM-DD HH:mm）；不持有状态、不做缓存 —— Worker 已输出结构化 JSON，各组件自行 fetch 与渲染
│   │   │   └── stores/
│   │   │       ├── useAppStore.ts  # 全局应用状态
│   │   │       └── useThemeStore.ts  # 主题状态
│   │   ├── basemap/
│   │   │   ├── basemapPresets.ts  # 底图预设纯数据（BASEMAP_PRESETS + ALL_BASEMAP_PRESETS + URL_LAYER_OPTIONS，零 ol/cesium 依赖，自 ol 域迁入）
│   │   │   ├── basemapOptions.ts  # 底图选项常量 + 公开 1-based URL 图层编号双向 helper（底图名为中文定义层动态维护，不做英文同步）
│   │   │   ├── basemapUrlBounds.ts # 底图 URL 编号纯数值边界（零依赖，供入口路由与 useUrlParamStore 校验，由 check-basemap-catalog 校核）
│   │   │   ├── basemapRegistry.ts  # 双引擎底图选择规范化、旧路由兼容与历史年份分组
│   │   │   ├── useWaybackCatalog.ts  # ESRI Wayback 动态历史影像目录与视口变更筛选（OL/Cesium 共用 composable，按需加载、viewport-changes 过滤与覆盖率标注）
│   │   │   ├── waybackDateMatch.ts  # ESRI Wayback 日期匹配纯函数（exact/on_or_before/on_or_after/closest + maxDiffDays，迁移自 GEHi）
│   │   │   ├── remoteServicePersistence.ts  # 自定义 XYZ/MVT 持久化、WMS 样式快照与查询源注册辅助（R2-W3 拆分）
│   │   │   ├── remoteServices.ts  # 在线服务注册表（WMS/WMTS/MVT/XYZ/ArcGIS 元数据 SSOT：多子层选择/顺序、逐层参数、渲染签名、TOC 动作与引擎定位 API）
│   │   │   ├── remoteServiceImport.ts  # 在线源事务：引擎 staging、共享记录更新仲裁、原子提交与旧源补偿
│   │   │   ├── remoteServiceNodeBuilder.ts  # 注册表记录 → TOC「在线服务」分组节点（folder + 多选子图层叶子；WMS/WMTS/ArcGIS 动态支持拖拽排序）
│   │   │   ├── remoteServiceTocActions.ts  # rsvc: 前缀 TOC 动作分流器（显隐/子图层勾选/移除/引擎定位直调注册表）
│   │   │   ├── arcgisAttributeQuery.ts  # ArcGIS REST 属性查询（/{layerId}/query 点查 + 多子层合并 + esri 类型映射）
│   │   │   ├── identifyPresentation.ts  # 要素点查结果展示渲染（HTML 构建 + HTML 转义，OL/Cesium 双引擎共用）
│   │   │   ├── catalogProjection.ts  # 图源目录投影（磁盘目录 → 图源目录元数据）
│   │   │   ├── catalog/  # 底图目录注册表（分类/图层登记，preset 元数据 + 完整图层定义）
│   │   │   │   ├── index.ts  # 统一底图目录公共入口（barrel export）
│   │   │   │   ├── layers.ts  # 引擎无关的图层定义注册表（definitions/index.ts 在模块加载时登记）
│   │   │   │   ├── registry.ts  # 统一底图目录注册表（以 ALL_BASEMAP_PRESETS 生成分类元数据）
│   │   │   │   ├── taxonomy.ts  # 底图分类判定（仅改 metadata，不改 id/顺序/编号）
│   │   │   │   └── types.ts  # 统一底图目录类型（引擎无关，纯数据）
│   │   │   ├── comboBasemaps.ts  # 组合底图 id 判定 isComboBasemapId（纯数据；组合条目经 catalog tags 进入目录树）
│   │   │   ├── definitions/  # 瓦片底图层定义 SSOT（307 条，OL/Cesium 共用，零引擎依赖）
│   │   │   │   ├── types.ts  # TileLayerDefinition（含 zBand 渲染带）/ TileLoadMethod / CoordCorrection / ProxyMode / TileLayerContext
│   │   │   │   ├── resolveTileUrl.ts  # 纯函数：占位符替换 + 纠偏/代理拼 URL（不读 publicRuntime）
│   │   │   │   ├── validate.ts  # 定义校验：id/order 唯一、order 连续、correction+direct 冲突等
│   │   │   │   ├── category-service.ts  # 服务类定义（2 条）
│   │   │   │   ├── category-imagery.ts  # 影像类定义（39 条，含 NASA GIBS 9 条与 ESRI World Imagery / 法国 IGN / 西班牙 PNOA / USGS NAIP 实测影像；ESRI Ocean Base/Reference 已迁电子类）
│   │   │   │   ├── category-terrain.ts  # 地形类定义（55 条，含 Maps-for-Free 12 条、NASA GIBS 9 条、EOX terrain-light / GEBCO，以及 Thunderforest 自然地貌/户外地形与 Tracestrack Topo 3 种栅格）
│   │   │   │   ├── category-electronic.ts  # 电子类定义（155 条，含纠偏/proxy/skipHighResTile 声明；NASA GIBS 12 条专题/透明注记/WMS 火点、NOAA/EUMET WMS、Waymarked/OpenSnowMap/OSM 社区层、Thunderforest 8 种交通/城市/主题样式、Tracestrack 标准中文图、Mella 代理/直连配对、德国 basemap.de/BKG/PDOK/日本 GSI 电子底图、ESRI Ocean Base/Reference 等电子专题）
│   │   │   │   ├── category-historical.ts  # 历史类定义（10 条）
│   │   │   │   ├── category-vector.ts  # 矢量类定义（46 条，MVT，仅 OL；天地图 MVT 主题族 5 条共用同一瓦片模板、仅样式表切换，Stadia 7 种官方矢量样式、Maptoolkit 无 key 夏日/徒步 MVT、Tracestrack Topo 矢量，NASA FIRMS 火点因 GIBS MVT 端点 404 改走 WMS，水彩已迁电子类）
│   │   │   │   ├── category-recommended.ts  # 精选底图显式清单（24 条生效 preset id，含 NASA SRTM 高程与天地图 MVT 三款主题；门禁按文本计数 26，含 2 条注释占位；可自由增删改，与预设顺序解耦）
│   │   │   │   └── index.ts  # 聚合 TILE_LAYER_DEFINITIONS（按 order 排序）+ getDescriptorById / resolveRuntimeTokenPoolKey
│   │   │   ├── ui/
│   │   │   │   └── useBasemapCatalogUi.ts  # 底图目录树 UI 状态（搜索 + 三层展开，OL/Cesium 共用，零引擎依赖）
│   │   │   ├── capabilitiesProxy.ts  # 能力文档拉取的后端代理兜底注入器（自签证书/CORS 直连失败时经 /proxy 重试）
│   │   │   ├── wms/  # WMS/ArcGIS 协议适配分层（入口只做编排与缓存）
│   │   │   │   ├── arcgisRest.ts  # ArcGIS REST 元数据/点查/切片与导出模板/WMS 端点探测
│   │   │   │   ├── capabilities.ts  # WMS GetCapabilities XML 解析（图层树/CRS 策略/范围）
│   │   │   │   ├── geoBbox.ts  # 经纬度 bbox 校验与并集、Web 墨卡托换算
│   │   │   │   ├── transport.ts  # Capabilities 文本与点查 JSON 取数通道（超时 + 代理兜底）
│   │   │   │   ├── types.ts  # 服务元信息 WmsServiceInfo 与请求策略契约
│   │   │   │   ├── getFeatureInfo.ts  # OGC WMS GetFeatureInfo（1.1.1 X/Y / 1.3.0 I/J + CRS 轴序）
│   │   │   │   └── urlDetect.ts  # URL 形态识别、候选端点构建、查询参数工具
│   │   │   ├── wmsService.ts  # WMS/ArcGIS 服务解析入口（解析顺序编排 + 结果缓存）
│   │   │   ├── xyzWmtsCapabilities.ts  # XYZ 行序判定 + WMTS GetCapabilities 轻量解析（纯 JS 零 OL 依赖）
│   │   │   ├── osmTileFallback.ts  # OSM 反拦截策略单一真源（官方模板/德国镜像/拦截占位图字节特征，OL 与 Cesium 共用）
│   │   │   └── useSharedCustomBasemapUrl.ts  # OL/Cesium 共用的 custom/Wayback URL 运行时 SSOT 与本机持久化
│   │   ├── chat/
│   │   │   ├── agent/
│   │   │   │   ├── AgentExecutor.ts  # Agent 响应拦截与工具调用
│   │   │   │   ├── agentCompassTool.ts  # Agent 罗盘控制工具（按当前地图中心启用 + 武装卦象选择会话）
│   │   │   │   ├── agentGeocodingTools.ts  # Agent 双向地理编码只读工具（坐标↔地名，高德/天地图/Nominatim）
│   │   │   │   ├── compassAnalysisSession.ts  # 罗盘区域分析一次性会话标志（5 分钟过期）
│   │   │   │   ├── agentMapPresets.ts  # Agent 安全底图白名单（排除 custom/local，Agent 仅提交 presetId）
│   │   │   │   ├── mapCommandAdapters.ts  # Agent 地图指令适配器入口（维持既有导入路径的 re-export）
│   │   │   │   ├── mapCommand/  # 地图命令适配分层
│   │   │   │   │   ├── cesiumAdapter.ts  # Cesium 相机飞行/底图切换/GeoJSON 导入适配
│   │   │   │   │   ├── olAdapter.ts  # OL 视图动画/底图切换/搜索建层适配
│   │   │   │   │   ├── presentationCommands.ts  # Agent 符号/标注白名单参数校验与统一表达事务
│   │   │   │   │   └── shared.ts  # 两引擎共用的坐标/bbox 校验与动画 Promise 包装
│   │   │   │   ├── MapCommandBus.ts  # Agent 地图命令路由器（setMapView/zoomToExtent/switchBasemap 等白名单命令）
│   │   │   │   └── mapContextSnapshot.ts  # 发送时地图状态快照协议（runtime 主源 + URL 安全回退）
│   │   │   ├── components/
│   │   │   │   ├── ChatConfigPanel.vue
│   │   │   │   ├── ChatConfigPanel.ts  # AI 对话配置面板实例层（通道切换、API Key 校验与模型选择）
│   │   │   │   ├── ChatInputBar.vue
│   │   │   │   ├── ChatInputBar.ts  # 对话输入栏实例层（快捷键发送、高度自适应与停止生成）
│   │   │   │   ├── ChatMessageList.vue
│   │   │   │   ├── ChatMessageList.ts  # 对话消息列表实例层（Markdown 渲染、代码复制与自动滚底）
│   │   │   │   ├── ChatPanelContent.vue
│   │   │   │   ├── ChatPanelContent.ts  # 对话容器实例层（多会话编排/RAF合帧流式/工具多轮调用/编辑重发/重试）
│   │   │   │   ├── ChatSessionDrawer.vue
│   │   │   │   ├── ChatSessionDrawer.ts  # 历史会话管理悬浮抽屉实例层（排序/相对时间/行内重命名/Esc关闭）
│   │   │   │   └── ChatServiceStatus.vue
│   │   │   │   └── ChatServiceStatus.ts  # 对话服务状态栏实例层（模式徽标、额度展示与面板唤醒）
│   │   │   ├── composables/
│   │   │   │   ├── chatIntentFallback.ts
│   │   │   │   ├── chatStreamHelpers.ts  # 工具签名去重/摘要、地图徽标、首条位置文本与 RAF/打字机控制器
│   │   │   │   ├── useAgentConfig.ts
│   │   │   │   ├── useAgentMapContext.ts
│   │   │   │   ├── agentConfig/  # 配置与模式分层（状态/路由/个人配置/LLM 调用）
│   │   │   │   │   ├── configState.ts  # 默认值、额度归一、模型存储键 + reactive 状态与 computed
│   │   │   │   │   ├── llmCall.ts  # 三通道 LLM 调用（默认 AI / 个人 Key / 后端代理）
│   │   │   │   │   ├── personalConfig.ts  # 个人配置读写、模型列表与偏好持久化
│   │   │   │   │   ├── routing.ts  # 模式判定/切换、服务状态与额度刷新
│   │   │   │   │   └── streamPolicy.ts  # 流式模式四态 SSOT（用户 default/auto/on/off + 管理员三态、两层解析、localStorage v2、共享响应式）
│   │   │   │   ├── useChatAgentConfig.ts  # 工厂入口（装配四组方法到同一 reactive）
│   │   │   │   ├── useChatOrchestrator.ts  # AI 流式对话、工具多轮编排与快捷命令状态机
│   │   │   │   ├── useChatSession.ts
│   │   │   │   └── useChatSessionActions.ts  # 多会话创建/切换/重命名/删除确认/清空与导出
│   │   │   ├── constants/
│   │   │   │   ├── agentCapabilityRegistry.ts  # 工具能力注册表 SSOT（分组/触发词/罗盘机制段，派生 router 与 Prompt）
│   │   │   │   ├── agentToolsSchema.ts  # Agent Function Calling 工具声明与 System Prompt（机制段按需注入）
│   │   │   │   ├── agentToolRouter.ts  # 按用户意图筛选工具子集（从注册表派生触发词）
│   │   │   │   ├── basemapQuickCommands.ts  # 底图切片预设快捷命令（含规则表一致性校验）
│   │   │   │   └── tileIntentPresets.ts  # 瓦片语义预设表（自然语言→presetId/URL，禁模型拼参数）
│   │   │   ├── skills/
│   │   │   │   ├── georefSkill.ts  # AI 影像重建 Skill 渐进披露契约（触发词 / 3 流水线工具 + export_layer_tif / SOP 提示词 / 快捷技能项）
│   │   │   │   ├── georefSkillHelpers.ts  # AI 影像重建 Skill 纯辅助函数（bbox 裁剪 / 参数规范化 / 分幅解析 / 错误脱敏）
│   │   │   │   └── georefSkillExecutor.ts  # AI 影像重建 Skill 前端执行器（预检 / 启动与轮询上屏 / 断点续跑 / rasterId 导出，100% 前端执行）
│   │   │   └── stores/
│   │   │       └── useChatStore.ts  # Chat 状态
│   │   ├── command-bus/
│   │   │   ├── GISCommander.ts  # Agent 工具门面（检索/底图/相机/天气；地图变更经 MapCommandBus）
│   │   │   ├── gisCommanderSearch.ts  # 附近意图识别、Nominatim/高德分级检索与定位落地（R2-W3 拆分）
│   │   ├── compass/
│   │   │   ├── components/
│   │   │   │   ├── CompassControlPanel.vue
│   │   │   │   ├── CompassControlPanel.ts  # 罗盘控制面板实例层（主题切换、旋转锁与透明度调节）
│   │   │   │   └── PalaceExplanationPanel.vue
│   │   │   │   └── PalaceExplanationPanel.ts  # 罗盘宫位详解面板实例层（二十四山/二十八宿释义展示）
│   │   │   ├── services/
│   │   │   │   ├── CompassManager.ts  # 罗盘管理器（生命周期/事件/URL 同步薄壳）
│   │   │   │   ├── compassCanvasStyle.ts  # 罗盘原生 Canvas 渲染样式（像素量测/视口判定/分层绘制）
│   │   │   │   ├── compassCanvasGeometry.ts  # Canvas 层边界/宫格几何（circle 弧线与 polygon 直线共用）
│   │   │   │   ├── compassDrawUtils.ts  # 罗盘绘制纯工具（颜色/角度/径向文字/共享常量）
│   │   │   │   ├── compassHitTest.ts  # 宫位极坐标命中判定（2D 像素 / 3D 测地共用单一算法）
│   │   │   │   ├── drawCompassTexture.ts  # 罗盘通用 Canvas 纹理绘制（含选中扇区高亮，供 2D/3D 共用）
│   │   │   │   ├── index.ts  # 路由与守卫
│   │   │   │   └── urlState.ts  # 罗盘 URL 状态编解码
│   │   │   ├── stores/
│   │   │   │   └── useCompassStore.ts  # 罗盘状态
│   │   │   ├── svg/
│   │   │   │   ├── feng-shui-compass-svg.ts  # 风水罗盘 SVG 渲染器（纯几何计算 + SVG 输出，模板经 render proxy 调用）
│   │   │   │   ├── feng-shui-compass-svg.vue
│   │   │   │   ├── Explanation/
│   │   │   │   │   ├── circle_explanation.json
│   │   │   │   │   ├── compass_explanation.json
│   │   │   │   │   ├── dark_explanation.json
│   │   │   │   │   ├── polygon_explanation.json
│   │   │   │   │   └── simple_explanation.json
│   │   │   │   ├── themes/
│   │   │   │   │   ├── index.ts  # barrel export
│   │   │   │   │   ├── theme-compass.ts
│   │   │   │   │   ├── theme-crice.ts
│   │   │   │   │   ├── theme-dark.ts
│   │   │   │   │   ├── theme-polygon.ts
│   │   │   │   │   ├── theme-simple.ts
│   │   │   │   │   └── images/
│   │   │   │   │       ├── theme-compass-preview.png  # 罗盘主题预览图
│   │   │   │   │       ├── theme-crice.png           # Crice 主题预览图
│   │   │   │   │       ├── theme-dark-preview.png    # 暗色主题预览图
│   │   │   │   │       └── theme-polygon-preview.png  # 多边形主题预览图
│   │   │   │   └── types/
│   │   │   │       ├── common.ts
│   │   │   │       ├── compass.ts
│   │   │   │       ├── index.ts  # barrel export
│   │   │   │       └── theme.ts
│   │   │   └── utils/
│   │   │       ├── compassStyleUtils.ts   # 罗盘背景 CSS 变量工具（纯函数）
│   │   │       ├── explanationLookup.ts  # 罗盘宫位解释查询
│   │   │       └── themeExplanationMapper.ts  # 主题-解释文件映射
│   │   ├── components/
│   │   │   ├── CesiumExtentPicker.vue  # 三维范围框选（ScreenSpace 左键拖拽 + 椭球拾取，ExtentPicker 镜像，V3.6.14）
│   │   │   ├── CesiumExtentPicker.ts  # 3D 框选实例层（椭球拾取/预览实体/相机旋转守卫）
│   │   │   ├── cesiumExtentFrame.ts  # 3D 取景框装饰实体管理（贴地双层边框 + 四角 L 角标 + 尺寸标牌）
│   │   │   ├── ExtentPicker.vue  # 地图范围框选（自包含 DragBox）
│   │   │   ├── ExtentPicker.ts  # 地图范围框选实例层（DragBox 交互与范围事件派发）
│   │   │   ├── GisDropOverlay.vue  # 双引擎统一拖拽投放覆盖层（HUD Sci-Fi 风格，OL/Cesium 共用）
│   │   │   ├── GisDropOverlay.ts  # 拖拽覆盖层实例层（title/tag/hint 文案入参）
│   │   │   └── Magic/
│   │   │       ├── useDelaunay.ts
│   │   │       ├── useFluid.ts
│   │   │       ├── useGravity.ts
│   │   │       ├── useRingExplosion.ts
│   │   │       ├── useSingularity.ts
│   │   │       └── useWave.ts
│   │   ├── composables/
│   │   │   ├── ui/  # 弹层行为 hook（原语层与业务弹层共用）
│   │   │   │   ├── useAnchoredPosition.ts  # 锚点固定定位几何计算与视口/尺寸监听（按可用空间翻转与夹取）
│   │   │   │   ├── useDismissable.ts  # Esc + 外部指针关闭（模块级层级栈，只有最顶层响应）
│   │   │   │   ├── useFocusTrap.ts  # 焦点陷阱（Tab 循环 / 初始焦点 / 关闭归还 / 逃逸拉回）
│   │   │   │   └── useScrollLock.ts  # 滚动锁（引用计数 + 滚动条宽度补偿 + 原值还原）
│   │   │   ├── useAnchoredMenu.ts  # 锚点弹层视口定位（菜单内联样式 + 子菜单左右展开判定）
│   │   │   ├── useCellEditing.ts  # 单元格就地编辑状态机
│   │   │   ├── useDragSort.ts  # 拖拽排序状态机（鼠标 + 触摸）
│   │   │   ├── useLongPress.ts  # 触摸长按识别（计时 / 漂移取消 / 多指取消）
│   │   │   ├── useRequestToken.ts  # 请求竞态令牌（递增序号 + 过期响应静默丢弃）
│   │   │   └── useTimerRegistry.ts  # 定时器/帧回调统一托管（卸载自动释放）
│   │   │   ├── usePanelDragResize.ts  # 浮层面板拖拽 + 八向缩放 + 视口夹取（移动端底部停靠）
│   │   │   ├── useVirtualRows.ts  # 定高行虚拟滚动窗口（可视区 + overscan → 渲染区间）
│   │   ├── data-import/
│   │   │   ├── archiveProcessor.ts  # 归档解包（geoJsonTasks 识别 tileset.json 并记录 CESIUM_ONLY 错误而非产出伪 GeoJSON，V3.7.38）
│   │   │   ├── batchProcessor.ts  # 批量数据分类
│   │   │   ├── cesiumWarmup.ts  # Cesium 主脚本空闲预热（首屏就绪 6s + idle 后显式调用 ensureCesiumLoaded() 后台预载，saveData 跳过）
│   │   │   ├── crsAware.ts  # ⚠️ 转发壳（canonical 在 crs/crsAware.ts）
│   │   │   ├── crs-engine.ts  # ⚠️ 转发壳（canonical 在 crs/crs-engine.ts）
│   │   │   ├── dataDispatcher.ts  # 数据格式分发（JSON 分支与 glb/gltf 识别三维专用数据并抛 CESIUM_ONLY 提示，V3.7.38）
│   │   │   ├── decompressFile.ts  # ZIP 解压
│   │   │   ├── decompressor.ts  # 通用解压器
│   │   │   ├── yieldUi.ts  # 主线程让步、双 rAF 与隐藏页定时兜底；外部导入遮罩由 pipeline 自动驱动
│   │   │   ├── deferredGisAssets.ts  # 延迟 GIS 资源
│   │   │   ├── deferredGisWarmupLauncher.ts  # GIS 预热启动
│   │   │   ├── fetchFileWithProgress.ts  # 跨引擎转换前远程文件下载：统一 loading 遮罩 + 字节进度 + 可取消
│   │   │   ├── gisUploadPayload.ts  # GIS 载荷构建函数 SSOT（createUploadPayloadsFromFiles/Folder/Entries）
│   │   │   ├── importIntake.ts  # 外部导入公共入口：活动场景路由与延迟获取纳入同一任务
│   │   │   ├── jsonReader.ts  # 大 JSON 在临时 Worker 内读取/解析，取消即终止、已解析对象保持身份
│   │   │   ├── largeFileConfirm.ts  # 大体积数据导入前遮罩确认工具（≥50 MB 警告 / ≥200 MB 高危，交由用户决策）
│   │   │   ├── progressFormat.ts  # 导入任务与统一 loading 遮罩共用的进度/字节格式化纯函数
│   │   │   ├── importActivityBridge.ts # 零 pipeline 依赖的导入活动桥接层（供 App/GlobalLoading 首屏消费，由 pipeline 模块绑定）
│   │   │   ├── useImportActivity.ts  # 全局居中 HUD/TOC 活动投影、阶段真实进度、活跃优先与取消
│   │   │   ├── pipeline/  # 双引擎导入生命周期协议，不持有 SDK 对象或第二份图层元数据
│   │   │   │   ├── types.ts  # 请求/结果/逐项上下文、提交回执、反馈与定址输入契约
│   │   │   │   ├── service.ts  # 注册场景端口、任务编排、逐项终态、取消/期限、输入续传及有界摘要
│   │   │   │   ├── scheduler.ts  # 全局两项重任务、场景独占、输入等待归还名额与队列取消
│   │   │   │   ├── transfer.ts  # 流式 Fetch 字节进度、HTTP 校验、取消 reader 与有界初始缓冲
│   │   │   │   ├── resourceScope.ts  # 逆序幂等补偿与同步提交所有权转交，清理取消后的迟到分配
│   │   │   │   ├── errors.ts  # HTTP/SDK/任意异常与 cause 归一化，凭证脱敏及受控退出分类
│   │   │   │   ├── feedback.ts  # 单一终态消息出口、真实消费者回退、批次汇总与结构化失败优先
│   │   │   │   ├── layerHealth.ts  # 场景/引擎/owner 健康聚合，修订替换隔离与监听注销
│   │   │   │   └── index.ts  # 公共 pipeline API 与健康协议导出
│   │   │   ├── index.ts  # 路由与守卫
│   │   │   ├── loadJsZip.ts  # JSZip 动态加载
│   │   │   ├── mapRuntimeDeps.ts  # OL 运行时依赖
│   │   │   ├── rasterUtils.ts  # 栅格工具（拉伸/NoData/数据范围）
│   │   │   ├── rasterColorRamp.ts  # 单波段栅格色带注册表（14 条，含灰度/高程/Viridis）+ 默认色带识别（锁眼/全色→黑白），二三维共用
│   │   │   ├── rasterPreview.ts  # 双引擎共享栅格显示预算、分源窗口读取与像素进度
│   │   │   ├── shpPacketBuilder.ts  # SHP 包构建
│   │   │   ├── textDecoder.ts  # 文本解码
│   │   │   ├── threeDOnlyData.ts  # 三维专用数据识别与提示（3D Tiles 根 JSON / Georef 坐标重建标记 / tileset.json / glb/gltf → 请切换三维视图，code=CESIUM_ONLY，V3.7.38）
│   │   │   ├── useGisDropZone.ts  # 通用 GIS 文件拖拽导入 composable（isDragging/dragKind + 四事件处理器；支持 TOC 图层跨引擎拖拽落点）
│   │   │   ├── useGisLoader.ts  # GIS 上传载荷解析与分发（二维拖入 3D Tiles/坐标重建 ZIP/GLB 时给出三维视图提示，V3.7.38）
│   │   │   ├── useKmzLoader.ts
│   │   │   ├── useSharedResourceLoader.ts
│   │   │   ├── useAmapBuildingFetch.ts  # 高德抓取编排（建筑单层 + 五层全量矢量 startVectorFetch 分层出包，V3.7.38）
│   │   │   ├── useTdtBuildingFetch.ts  # 天地图抓取编排（建筑单层 + 全量多选分层 startVectorFetch + 分层出包，V3.6.17）
│   │   │   ├── useTencentBuildingFetch.ts  # 腾讯建筑白模抓取编排（范围→抓取→GeoJSON→包File入库，V3.6.11）
│   │   │   ├── vectorUtils.ts  # 矢量工具（文本解码/类型归一）
│   │   │   ├── webglRasterRenderer.ts  # WebGL 栅格渲染
│   │   │   ├── crs/
│   │   │   │   ├── coordTransform.ts  # 坐标转换（GCJ-02/WGS84）
│   │   │   │   ├── crsAware.ts  # CRS 感知层
│   │   │   │   ├── crsConfirm.ts  # 非原生坐标系（非 4326/3857）导入前遮罩确认工具（解析摘要 + waitForInput overlay 暂停 + 栅格双模确认）
│   │   │   │   ├── rasterReproject.ts  # 非原生 GeoTIFF 前后端双模重投影公共工具（推荐策略、后端重投影 API、proj4 控制网重采样）
│   │   │   │   ├── crs-engine.ts  # CRS 引擎（override > .prj > KML > 预探测 > 默认 4326；输出 confidence/ambiguous/hint）
│   │   │   │   ├── crsPresets.ts  # 中国常用高斯-克吕格（CGCS2000/西安80/北京54）带号 ↔ EPSG 映射与 proj4 定义生成；零依赖
│   │   │   │   ├── sourceSnapshot.ts  # 导入前的源几何快照注册表（非响应式、有上限）：支撑「导入后重设源坐标系」；重投影一经执行原始数值即丢失，故必须在变换前留存
│   │   │   │   └── crsUtils.ts  # CRS 检测与注册（GeoJSON/KML/SRID 探测、量级推断、本地/后端 pyproj 动态注册）
│   │   │   ├── parsers/
│   │   │   │   ├── amapAoiParser.ts  # 高德 AOI 解析
│   │   │   │   ├── amapBuildingFetcher.ts  # 高德建筑白模矢量抓取（管理端 amap_key，全局整数 (R,N) 接缝缝合与 RFC 7946 输出）
│   │   │   │   ├── amap/  # 高德矢量瓦片全要素解析（五层 + 样式映射 + 全局整数拓扑 + 安全多环裁剪，V3.7.38）
│   │   │   │   │   ├── amapRenderClassMap.json  # 高德精简渲染分类映射（官方样式 2.0.2.45 + iconClass 预编译，供 styleMap.ts 使用）
│   │   │   │   │   ├── clip.ts  # WGS-84 bbox 安全多环裁剪（点/线/面，Liang-Barsky + SoS 半平面多环裁剪）
│   │   │   │   │   ├── coords.ts  # 瓦片内坐标 ↔ 全局整数 (R,N) ↔ GCJ-02/WGS-84、path2GlobalInt/path2Coords、瓦片边界计算
│   │   │   │   │   ├── decode.ts  # 帧解包（gzip+protobuf）+ 全局整数提取 extractAmapTileFeaturesInt + 五层 GeoJSON 出口
│   │   │   │   │   ├── fetch.ts  # 双数据变体抓取（先全量解码至 (R,N) 拓扑缝合/去重/审计，再投影与安全裁剪）+ 下载
│   │   │   │   │   ├── pbf.ts  # protobuf 底层（reader / packed 数组 / schema 驱动 decodeMsg）
│   │   │   │   │   ├── styleMap.ts  # 官方样式映射访问（POI 分类 / 区域填色 / 样式派生字段）
│   │   │   │   │   └── topology.ts  # 全局 (R,N) 拓扑（规范去重 / 建筑接缝缝合 / 近重复去重 / 区域多 LOD 去重与缝合 / 重叠审计）
│   │   │   │   ├── amapVectorFetcher.ts  # 高德全量矢量抓取入口（re-export 图层字典/解码/拓扑/裁剪/抓取）
│   │   │   │   ├── amapVectorLayers.ts  # 高德五层字典（poi/road/region/building/transit）+ 选择归一化 + 变体映射
│   │   │   │   ├── dbfParser.ts  # DBF 解析
│   │   │   │   ├── kmlParser.ts  # KML/KMZ 解析
│   │   │   │   ├── kmlStyleParser.ts  # KML 样式解析
│   │   │   │   ├── shpParser.ts  # Shapefile 解析
│   │   │   │   ├── shp/  # Shapefile 解析分层
│   │   │   │   │   ├── datasets.ts  # 数据集组织与几何类型归一
│   │   │   │   │   ├── dbfAttributes.ts  # DBF 属性表读取与字段映射
│   │   │   │   │   ├── encoding.ts  # 编码探测（GBK / UTF-8 等）
│   │   │   │   │   └── geoValidation.ts  # 几何有效性校验与修复
│   │   │   │   ├── tabularParser.ts  # CSV / WKT → GeoJSON（本系统导出的 CSV/TXT 回读入口；列名与导出侧共用同一契约）
│   │   │   │   ├── tdtBuildingFetcher.ts  # 天地图建筑矢量抓取（浏览器 VTS 解码、权限错误处理）
│   │   │   │   ├── tdtBuildingTopology.ts  # 天地图建筑跨瓦片拓扑融合（复用共享平面内核：SoS 裁剪、孔感知 Union、RFC 7946 输出）
│   │   │   │   ├── tdt/  # 天地图矢量抓取与拓扑分层
│   │   │   │   │   ├── decode.ts  # 三种编码变体（标准/前导层/裸块）解析与统一出口
│   │   │   │   │   ├── fetch.ts  # 瓦片抓取（重试/限速/进度）+ GeoJSON 下载
│   │   │   │   │   ├── pbf.ts  # protobuf 底层（varint/字段/命令/值/标签/图层/要素）
│   │   │   │   │   ├── tileMath.ts  # 经纬度↔瓦片、pk 编码、瓦片数估算
│   │   │   │   │   └── topology/  # 分层拓扑（规则见 tdtVectorTopology 头注释）
│   │   │   │   │       ├── builders.ts  # 面/线/点拓扑构建与 S8 融合
│   │   │   │   │       ├── geometry.ts  # 瓦片坐标/裁剪/面积/包含判定
│   │   │   │   │       ├── props.ts  # 标签提取与属性稳定化
│   │   │   │   │       └── rings.ts  # 环嵌套 / 同 id 面合并 / 残余重叠审计
│   │   │   │   ├── tdtVectorFetcher.ts  # 入口（re-export 抓取/解码/拓扑）
│   │   │   │   ├── tdtVectorLayers.ts  # 天地图 12 层字典（码→中文含义→关键属性→拓扑策略，V3.6.17）
│   │   │   │   ├── tdtVectorTopology.ts  # 天地图全量分层拓扑（CE/AP 按 id 合：buffer 盒裁剪 + 瓦片核心裁剪恢复（多环化，V3.6.17） + 接缝条件 Union + 守恒回退 + 洞嵌套；CK/BM 按 S8 分组连通融合；点线裁剪去重；残余重叠洞感知审计，AP 豁免纯包含，V3.6.17）
│   │   │   │   ├── tencentBuildingFetcher.ts  # 腾讯建筑白模矢量抓取（全局整数像素清洗/规范去重/近重复去重/重叠审计/RFC 7946 输出）
│   │   │   │   ├── topology/  # 三源共享纯 TS 平面几何与布尔内核（零依赖）
│   │   │   │   │   ├── planarBoolean.ts  # 局部原点平移 + 动态量化平面布尔（union/subtract/intersect/self_evenodd）与 SoS 半平面多环裁剪
│   │   │   │   │   └── planarRing.ts  # 原点平移面积、折返毛刺清洗、规范指纹、扫描线内点、奇偶层孔嵌套、RFC 7946 绕向与严格重叠/十字交叉判定
│   │   │   │   └── tifLoader.ts  # GeoTIFF 加载
│   │   │   ├── components/
│   │   │   │   ├── BuildingFetchPanel.vue  # 建筑抓取面板（腾讯/高德/天地图三源通用 + 高德/天地图分层多选 + 入库/下载）
│   │   │   │   ├── BuildingFetchPanel.ts  # 建筑抓取实例层（三源桥接/矢量源泛化多选/合规确认/范围表单/入库）
│   │   │   │   ├── GeorefAiGenerateWorkbench.vue  # 步骤 3 AI 生图工作台（API 配置 / 参照图 / 提示词 / 坐标元数据 / 前后对比结果卡）
│   │   │   │   ├── GeorefAiGenerateWorkbench.ts  # 步骤 3 AI 生图工作台实例层（物理分离范式）
│   │   │   │   ├── GeorefGridRestoreBox.vue  # 步骤 3 第三方分幅合并面板（manifest 自动回填 / 多图或 ZIP 拖入 / 槽位匹配矩阵 / 融合策略）
│   │   │   │   ├── GeorefGridRestoreBox.ts  # 步骤 3 第三方分幅合并面板实例层（物理分离范式）
│   │   │   │   ├── GeorefOneClickWorkbench.vue  # 一键全流程工作台（步骤 2 分组任务选择 / 步骤 3 引擎必填选填分层 / 统一可选参数抽屉）
│   │   │   │   ├── GeorefOneClickWorkbench.ts  # 一键全流程工作台实例层（物理分离范式）
│   │   │   │   ├── GeorefPipelineProgress.vue  # 一键全流程顶部运行态与交付态 Hero 卡（4 阶段分段进度条 / 前后对比 / 上屏与按需下载）
│   │   │   │   ├── GeorefPipelineProgress.ts  # 一键全流程进度与交付 Hero 卡实例层（物理分离范式）
│   │   │   │   ├── GeorefStudio.vue  # SidePanel 独立面板：四步聚焦向导（固定渐变头/步骤条/上下文胶囊 + v-show 保活滚动体 + 吸底动作坞）
│   │   │   │   ├── GeorefStudio.ts  # 坐标回注实例层（四步向导状态机/键盘导航/复制反馈/图片预览/吸底 CTA 编排）
│   │   │   │   ├── GeorefVectorizeWorkbench.vue  # 影像矢量化工作台（panel-surface 三卡结构 + AccordionCard 高级设置 + 填充轨滑杆 + hideActionBar）
│   │   │   │   └── GeorefVectorizeWorkbench.ts  # 影像矢量化工作台实例层（物理分离范式）
│   │   │   ├── composables/
│   │   │   │   ├── useGeorefAiGenerate.ts  # 步骤 3 通用 AI 生图 API 三通道编排、参照图自动继承、提示词联动与一次往返自动回注暂存
│   │   │   │   ├── georefPipelineHelpers.ts  # 一键流水线表单构建（start/resume）、错误提取与持久化辅助纯函数
│   │   │   │   ├── useGeorefPipeline.ts  # 一键全流程后台异步调度状态机（启动/轮询退避/40min 断点续跑/会话恢复/取消/自动上屏零强下/按需下载缓存）
│   │   │   │   ├── useGeorefBasemapSync.ts  # 坐标回注面板底图预设与活动地图引擎双向同步
│   │   │   │   ├── useGeorefDropzone.ts  # 坐标回注文件拖拽/校验（支持直接拖入 ZIP 自动提取 .georef.json）
│   │   │   │   ├── useGeorefExport.ts  # 步骤 1 在线底图框选导出、画幅比例、结构化估算指标与输出摘要徽章编排
│   │   │   │   ├── useGeorefGridRestore.ts  # 步骤 3 第三方多子图融合合并状态编排（清单解包 / 槽位匹配 / restore-grid）
│   │   │   │   ├── useGeorefRestore.ts  # 步骤 3 坐标重建编排（raster 暂存缓存/按需下载/加载到地图 + model3d）
│   │   │   │   ├── useGeorefTiffSource.ts  # 步骤 1 自有 GeoTIFF 来源编排（仅提取 .georef.json 或转换导出 PNG/ZIP）
│   │   │   │   ├── useGeorefVectorize.ts  # 步骤 4 矢量化预检防竞态、raster_id 免重传复用、四模式状态与自动分色上图
│   │   │   │   └── useGeorefVectorizeRules.ts  # 步骤 4 矢量化主色色卡组与指定 RGB 直提规则编辑状态
│   │   │   ├── utils/
│   │   │   │   ├── basemapTemplate.ts  # 通用底图模板解析（下载面板与坐标往返面板共用）
│   │   │   │   ├── georefAspectRatio.ts  # 坐标往返导出框选宽高比预设与 EPSG:3857 几何换算纯函数
│   │   │   │   ├── georefPromptBuilder.ts  # 坐标回注提示词拼装、文件大小格式化与上传校验纯函数
│   │   │   │   ├── extentFromFile.ts  # 矢量文件→4326 包围盒纯函数（GeoJSON/KML/KMZ/SHP，范围选择共享来源）
│   │   │   │   ├── extentMetrics.ts  # 范围度量纯函数（跨度/近似 km/比例缩略框，二三维选择器共用）
│   │   │   │   ├── extentFrameStyle.ts  # 范围框高对比测绘取景框共享色板与角标/标牌纯几何助手（零引擎依赖）
│   │   │   │   ├── extentSourceRegistry.ts  # 范围候选读取器的模块级注册表（provide/inject 失效时的兜底）
│   │   │   │   ├── extentFromLayers.ts  # 从地图图层枚举范围候选（managedLayerId 口径，选择器自行调用）
│   │   │   │   ├── georefGridUtils.ts  # 分幅网格预设常量、ZIP manifest 解包与文件名槽位匹配纯函数
│   │   │   │   ├── georefPipelineSession.ts  # 流水线最近任务 sessionStorage 追踪（40min TTL / 零凭证）与跨组件响应式快照引用
│   │   │   │   ├── georefPromptPresets.ts  # 坐标回注提示词预设（含 croplandParcel 耕地地块与 landCoverClassify 6 类固定 RGB 色表单一事实来源）
│   │   │   │   ├── georefTransfer.ts  # 坐标往返字节/元数据/文件名及 ZIP 打包与解包纯函数
│   │   │   │   └── georefVectorizeUtils.ts  # 影像矢量化纯函数（RGB 直提解析/预设、纯色地块配置、色卡合并拆分、GeoJSON 表达推导）
│   │   │   └── stores/
│   │   │       └── useDownloadStore.ts  # 下载任务状态
│   │   ├── data-protocol/
│   │   │   ├── featureKey.ts  # 要素唯一键生成
│   │   │   └── querySource.ts  # 统一数据源查询注册契约（注册期声明能力，点击期 resolve 统一信封）
│   │   ├── district/
│   │   │   ├── fiveLevelDistrictTypes.ts  # 五级行政区数据契约与常量（树/信封/搜索/落区/层级判定/年份）
│   │   │   ├── fiveLevelDistrictClient.ts # 五级行政区数据客户端（唯一访问 CF Worker /api/district/* 的入口）
│   │   │   └── districtViewScale.ts       # 五级视图尺度（OL 缩放上限/点尺度 + Cesium 最小取景距离 + 包围盒解析）
│   │   ├── geometry/
│   │   │   ├── geometryMetrics.ts         # 几何量算纯函数（球面面积/周长/Haversine 长度/顶点数 + 属性字段名常量）
│   │   │   └── layerGeometryMetrics.ts    # 整层几何量算（重建要素数组 + 汇总摘要，满足 revision 契约）
│   │   ├── layer-tree/
│   │   │   ├── dragPayload.ts  # TOC 图层跨容器拖拽内存载荷（dragover 不可读 dataTransfer 的补偿）
│   │   │   ├── factory.ts  # 标准节点工厂
│   │   │   ├── index.ts  # 路由与守卫
│   │   │   ├── protocol.ts  # 图层树协议常量
│   │   │   ├── engineTreePort.ts  # 图层树引擎端口（引擎域注册动作/数据集桥接）
│   │   │   ├── actions/
│   │   │   │   ├── contextActionManager.ts  # 右键菜单动作调度
│   │   │   │   ├── rasterExportService.ts  # 栅格图层无损 GeoTIFF（.tif）导出服务（file → data → blob → url，零引擎依赖）
│   │   │   │   └── unifiedActionRouter.ts  # 统一图层操作路由器（OL/Cesium 双引擎处理器注册 + 按引擎分发）
│   │   │   ├── composables/
│   │   │   │   ├── useGeocoding.ts  # 坐标工具/地理编码/高德 AOI 对话框逻辑（自 TOCPanel 抽离，已接线）
│   │   │   │   ├── useTreeActionDispatcher.ts  # TOC 树动作分发 + 多选集 + 拖拽排序（已接线）
│   │   │   │   ├── useSharedResources.ts  # 共享资源扫描/加载（包装 useSharedResourceLoader）
│   │   │   │   ├── useFileUpload.ts  # 文件/文件夹上传触发与进度视图（已接线）
│   │   │   │   ├── exportFormatting.ts  # 导出格式化工具（顶点展开/CSV 单元/下载）
│   │   │   │   ├── layerExportService.ts  # 图层导出服务
│   │   │   │   ├── styledKmlExport.ts  # KML/KMZ 带符号系统导出：标准样式 XML + Document 级 sidecar + KMZ 图标资源
│   │   │   │   ├── selectionManager.ts  # 选择状态管理
│   │   │   │   └── useLayerContextMenuActions.ts
│   │   │   ├── components/
│   │   │   │   ├── LayerPanel.vue
│   │   │   │   ├── LayerPanel.ts  # 图层列表面板实例层（显隐切换、透明度滑杆与顺序调整）
│   │   │   │   ├── LayerPropertiesDialog.vue  # 图层属性弹窗
│   │   │   │   ├── LayerPropertiesDialog.ts  # 图层属性弹窗实例层（元数据、坐标系与范围信息展示）
│   │   │   │   ├── SharedResourceTreeItem.vue  # 共享资源树节点
│   │   │   │   ├── SharedResourceTreeItem.ts  # 共享资源树节点实例层（目录递归展开与一键加载）
│   │   │   │   ├── TOCPanel.vue  # TOC 宿主面板（页签外壳 + 图层树 + 绘制/地理编码；样式与上传/共享资源已拆出）
│   │   │   │   ├── TOCPanel.ts  # TOC 实例层（显式赋值 geocoding / dispatcher，零 Object.assign；生命周期与动作编排）
│   │   │   │   ├── TOCStyleTab.vue  # TOC 样式编辑页签视图
│   │   │   │   ├── TOCStyleTab.ts  # TOC 样式编辑页签实例层（色卡模板/填充描边/透明度线宽与三路样式分发）
│   │   │   │   ├── TOCUploadAndSharedSection.vue  # TOC 上传区与共享资源卡片视图
│   │   │   │   ├── TOCUploadAndSharedSection.ts  # TOC 上传与共享资源实例层（拖拽上传/CRS预设/进度/目录扫描）
│   │   │   │   ├── TOCTreeItem.vue  # 递归树节点
│   │   │   │   └── TOCTreeItem.ts  # 节点实例层（展开态/多选/可见性/右键菜单定位/重命名）
│   │   │   ├── utils/
│   │   │   │   └── vectorLayerGuard.ts  # 矢量受管图层轻量守卫（零 OL/Cesium 依赖，供管线判定避免静态拉入导出器）
│   │   │   ├── menu/
│   │   │   │   ├── commandDispatcher.ts  # 菜单命令分发
│   │   │   │   ├── contextMenu.ts  # 右键菜单项构建
│   │   │   │   └── types.ts  # 菜单项/能力/多选上下文类型
│   │   │   └── stores/
│   │   │       ├── layer/
│   │   │       │   ├── index.ts  # barrel export
│   │   │       │   ├── layerHelpers.ts  # 图层工具函数
│   │   │       │   └── layerTreeBuilder.ts  # 图层树构建器
│   │   │       ├── layerRemovalHandler.ts  # 图层移除回调注册表（跨域解耦：引擎域注册、common 触发）
│   │   │       ├── useFeatureStyleStore.ts  # 要素高亮样式（原始样式 Map shallowRef 避免批量 Style 深度代理）
│   │   │       ├── useLayerStore.ts  # 图层状态（引擎无关，自 ol/stores 归位）
│   │   │       ├── useSwipeConfigStore.ts  # 卷帘配置
│   │   │       └── useTOCStore.ts  # TOC 元数据状态
│   │   │   ├── components/AmapAoiInjectDialog.vue  # 高德 AOI 注入弹窗（引擎无关，自 ol/search 上移）
│   │   │   ├── components/AmapAoiInjectDialog.ts  # 高德 AOI 注入弹窗实例层（JSON 解析校验与注入触发）
│   │   │   ├── style/
│   │   │   │   ├── useBatchPresentationEditor.ts  # 多选目标混合值与稀疏补丁批量编辑
│   │   │   │   ├── usePresentationEditor.ts  # TOC 统一表达编辑器 composable（读写/预览/提交/导入导出）
│   │   │   │   └── useStyleEditor.ts  # 样式模板目录 + 表单态 + 载荷构建（引擎无关，TOC 与 OL/Cesium 双侧消费）
│   │   ├── map-view/
│   │   │   ├── coordinateFormatter.ts  # 坐标格式化
│   │   │   ├── coordinateImportPayload.ts  # 坐标/AOI payload→GeoJSON 纯函数（2D/3D 共用导入载荷）
│   │   │   ├── units.ts  # 单位制工具（距离/面积公英制格式化）
│   │   │   ├── useUserLocation.ts  # 用户定位 composable（GPS+IP 双通道编排）
│   │   │   ├── userLocationMath.ts  # 定位纯工具（几何估算/URL 标记/开发者开关）
│   │   │   ├── coordinateInputHandler.ts  # 地图坐标输入处理（拾取/键盘/表单联动）
│   │   │   ├── usePositionCodeTool.ts  # 位置编码工具 composable（坐标→行政区码/编码解析）
│   │   │   ├── geo/
│   │   │   │   └── index.ts  # 路由与守卫
│   │   │   └── services/
│   │   │       ├── autoLocationMark.ts  # 进入系统自动 IP 定位并标记 loc=ip（失败静默）
│   │   │       ├── sharedGeolocation.ts  # 浏览器 GPS 并发共享与短窗口成功缓存
│   │   │       ├── userLocationContext.ts  # 用户定位上下文
│   │   │       └── userPositionCache.ts  # 用户位置缓存
│   │   ├── map-adapter/
│   │   │   ├── index.ts  # 跨引擎统一地图适配协议统一导出
│   │   │   ├── types.ts  # 引擎能力枚举与适配器类型定义
│   │   │   ├── IMapEngineAdapter.ts  # 统一地图引擎适配器抽象接口协议
│   │   │   ├── mapCommandBus.ts  # 统一地图命令总线（发布/订阅解耦）
│   │   │   └── useMapEngineAdapter.ts  # 适配器注册中心与响应式组合式函数
│   │   ├── shell/
│   │   │   ├── ControlsPanel.vue  # 侧栏导航外壳（engine 无关：2D/3D 子面板全部经 domainPanelRegistry 注入，卷帘状态走 swipeEnabled/disable-basemap-swipe 契约）
│   │   │   ├── ControlsPanel.ts  # 控制面板实例层（菜单分发/子面板互斥/卷帘配置，无 @ol 直连）
│   │   │   ├── domainPanelRegistry.ts  # 跨域异步面板注册表（由 app/HomeView 组合根注入 loader，消除 common→ol 与 ol→cesium 反向依赖）
│   │   │   ├── GlobalLoading.vue  # 全局 Loading 遮罩（含通用进度条与取消按钮）
│   │   │   ├── GlobalLoading.ts  # 全局 Loading 遮罩实例层（进度条/取消按钮/文案与显隐动画过渡）
│   │   │   ├── MagicCursor.vue  # 鼠标特效（粒子跟随）
│   │   │   ├── MagicCursor.ts  # 鼠标粒子特效实例层（六种物理/流体粒子效果切换与 Canvas 循环）
│   │   │   ├── Message.vue  # 消息提示 UI 组件
│   │   │   ├── Message.ts  # 全局消息提示灵动岛实例层（队列管理、脉冲动效与详情展开）
│   │   │   ├── PersistentAnnouncementBar.vue  # 持久公告条
│   │   │   ├── PersistentAnnouncementBar.ts  # 持久公告条实例层（跑马灯轮播与已读折叠）
│   │   │   ├── ResizeHandle.vue  # 面板拖拽调整手柄
│   │   │   ├── ResizeHandle.ts  # 面板拖拽手柄实例层（指针捕获与宽度阈值钳制）
│   │   │   ├── SidePanel.vue  # 侧边面板（Chat/工具箱/路线/罗盘/天气/影像坐标往返）
│   │   │   ├── SidePanel.ts  # 侧边面板实例层（新闻双通道竞速/缓存兜底/页签懒挂载）
│   │   │   ├── TopBar.vue  # 顶栏（Logo + 功能菜单 + 分享 + AI + 引擎切换）
│   │   │   ├── TopBar.ts  # 顶栏实例层（功能/魔法菜单含影像坐标往返入口、快捷地点、分享链接、日志监控开关）
│   │   │   ├── useMessage.ts
│   │   │   └── useMessageIslandMotion.ts
│   │   ├── music/  # 全站常驻琴音播放器与多声部合成领域（按需懒加载，跨路由/跨标签保持播放，支持 TopBar 滑翔停靠）
│   │   │   ├── components/
│   │   │   │   ├── GlobalMusicDock.vue  # 全站常驻播放器视图与样式（双 Teleport 隔离飞行画布与停靠本体，适配 TopBar/浮球/白玻三态）
│   │   │   │   └── GlobalMusicDock.ts  # 全站常驻播放器实例层（X.vue/X.ts 分离，桥接 useMusicDockController）
│   │   │   ├── composables/
│   │   │   │   ├── useGlobalMusicEngine.ts  # 全站常驻琴音播放引擎单例（严格按需加载 runtime，跨路由/跨标签保持播放）
│   │   │   │   └── useMusicDockController.ts  # 播放器控制器（模式自适应、GlobalLoading 延后滑翔、轨迹与弹入编排）
│   │   │   ├── data/
│   │   │   │   ├── scores/
│   │   │   │   │   ├── areYouLostPianoScore.ts  # 《Are You Lost》20 小节节选总谱构建器（4 降号、♩=95）
│   │   │   │   │   ├── lawrencePianoScore.ts  # 《Merry Christmas Mr. Lawrence》5 页 104 小节原版总谱构建器
│   │   │   │   │   └── missYouPianoScore.ts  # 《我好想你》完整版总谱构建器（1=A、♩=76）
│   │   │   │   ├── timbres.ts  # 7 档可选乐器音色枚举与菜单元数据
│   │   │   │   └── trackCatalog.ts  # 曲目目录、时间轴与段落查询纯函数
│   │   │   └── services/
│   │   │       ├── globalMusicBridge.ts  # 零重依赖状态与动作桥接（入口闭包唯一新增轻分片）
│   │   │       ├── musicDockTrailRenderer.ts  # Canvas 2D 彗星弧线飞行轨迹绘制器（上下行视口安全贝塞尔曲线）
│   │   │       ├── musicPreload.ts  # 完整演奏按需分片意图预热（hover/focus 仅写模块缓存，零首屏开销）
│   │   │       ├── musicSequencerRuntime.ts  # 多声部曲谱调度器与 Web Audio lookahead 运行时（≤ 700 行）
│   │   │       └── synth/
│   │   │           ├── balladPianoSynth.ts  # 抒情温暖钢琴独立混响总线（我好想你专用）
│   │   │           ├── characterSynths.ts  # 特色乐器合成器（八音盒 / 风琴 / 吉他）
│   │   │           ├── lawrencePianoSynth.ts  # 银色清透音乐会三角钢琴独立混响总线（Merry Christmas Mr. Lawrence 专用）
│   │   │           ├── physicalPianoSynths.ts  # 四套零依赖物理建模钢琴引擎合集（近场毛毡/模态/波导/交感共振）
│   │   │           └── pianoSynth.ts  # 琴音合成器总路由与清透三角钢琴音乐厅总线
│   │   ├── portrayal/  # 引擎无关的统一符号化、标注协议、高清点符号工坊与 9+4 模板库
│   │   │   ├── annotations.ts  # 独立WGS84注记经引擎项目codec入TOC
│   │   │   ├── classification.ts  # 纯函数分类与色带引擎（唯一值/分位数/等间距/自然间断、统计与重配色）
│   │   │   ├── components/
│   │   │   │   ├── PortrayalShowcasePanel.ts  # 双引擎 9+4 模板实景预览浮窗实例层
│   │   │   │   └── PortrayalShowcasePanel.vue  # 双引擎 9+4 模板实景预览浮窗视图与样式
│   │   │   ├── documents.ts  # StyleDocument 校验、归一化、合并与序列化
│   │   │   ├── expressions.ts  # 有界安全表达式求值器
│   │   │   ├── geojsonStyleExchange.ts  # 引擎中立 GeoJSON simplestyle 属性与 webgisPresentation sidecar 读写往返
│   │   │   ├── importDefaults.ts  # KML 来源保留与非 KML 导入模板选择策略
│   │   │   ├── index.ts  # portrayal 公共出口
│   │   │   ├── kmlStyleExchange.ts  # 引擎中立 KML 样式 XML 生成与 StyleDocument sidecar 往返
│   │   │   ├── layout.ts  # 跨引擎屏幕标签碰撞布局辅助
│   │   │   ├── presets.ts  # 角色预设与语义虚线映射
│   │   │   ├── project.ts  # 跨引擎表达项目快照编解码注册表
│   │   │   ├── resolve.ts  # 来源/预设/规则/覆盖与临时状态解析器（含图层级标注属性判据与图层名兜底开关；自动标注排除 _/$/portrayal_* 内部字段）
│   │   │   ├── routeDocument.ts  # 路线规划图层默认 StyleDocument 覆写模板（规则+避让区/草稿/顶点+labelText 标注+箭头 featureOverrides 角度；重绘保留用户定制）
│   │   │   ├── routeTourIcons.ts  # 路线逐步演示交通工具 SVG 图标注册表（drive/bus/ride/walk 映射与航向旋转策略）
│   │   │   ├── service.ts  # PresentationService 端口注册与串行更新事务
│   │   │   ├── showcasePort.ts  # 双引擎模板实景预览端口注册表与 3×3 WGS-84 样板生成器
│   │   │   ├── symbolForge.ts  # DPR=2 Canvas 2D 高清点符号工坊（圆点/水滴针/菱形/徽标，LRU 缓存）
│   │   │   ├── symbolIcon.ts  # 点符号 → PNG 图标（KMZ 打包专用，Canvas 镜像 OL RegularShape）
│   │   │   ├── symbolTemplates.ts  # 9 套点线面复合符号模板 + 4 套标准标注模板与点外缘安全偏移
│   │   │   └── types.ts  # 可序列化地图表达契约类型定义
│   │   ├── services/
│   │   │   └── runtimeMapTokens.ts  # 运行时地图 token 池（纯基础设施，仅依赖 @/api/backend，自 ol 域迁入）
│   │   ├── ui/  # UI 原语层：弹层行为与跨组件控件（不引入第三方组件库）
│   │   │   ├── index.ts  # 原语层出口（loading / confirm / overlayDialog；跨组件弹层行为统一从这里取）
│   │   │   ├── BrandIcon.ts  # 品牌图标（Google / GitHub / Vue / Docker）逻辑与静态 SVGs
│   │   │   ├── BrandIcon.vue  # 品牌图标视图组件（替代 Font Awesome 品牌图标与 BootCDN 依赖）
│   │   │   ├── loading.ts  # 全局 loading 控制（owner 隔离 + 实时进度 + 取消回调；文案由调用方传入）
│   │   │   ├── overlayDialog.ts  # 全局统一数据驱动交互遮罩状态与控制器（由 GlobalLoading 渲染，替代旧 UiDialog / UiConfirmHost）
│   │   │   ├── confirm.ts  # 统一确认服务（Promise API，底层委托 overlayDialog；替代 window.confirm 与各处自绘弹窗）
│   │   │   ├── AccordionCard.ts  # 通用手风琴卡片原语逻辑层（折叠态/受控展开，TOC 样式页、上传区、地图下载共用，V3.7.42）
│   │   │   ├── AccordionCard.vue  # 通用手风琴卡片原语视图
│   │   │   ├── selectOptions.ts  # 下拉选项过滤、禁用项跳过与多选切换纯函数
│   │   │   ├── UiEmpty.ts  # 空状态原语逻辑层
│   │   │   ├── UiEmpty.vue  # 空状态原语视图
│   │   │   ├── UiMenu.ts  # 菜单容器原语逻辑层（方向键 / Home / End 焦点游走）
│   │   │   ├── UiMenu.vue  # 菜单容器原语视图（role="menu"）
│   │   │   ├── UiPopover.ts  # 非模态锚点浮层原语逻辑层（定位 / 叠层关闭 / 焦点陷阱）
│   │   │   ├── UiPopover.vue  # 非模态锚点浮层原语视图（Teleport 到 body）
│   │   │   ├── UiTabs.ts  # 页签切换原语逻辑层（键盘左右/Home/End 导航与禁用跳过）
│   │   │   ├── UiTabs.vue  # 页签切换原语视图（role="tablist"）
│   │   │   ├── ThemedSelect.ts  # 系统主题下拉控件逻辑（替代原生 select；支持搜索/多选/分组/禁用，Teleport 到 body + fixed 定位）
│   │   │   └── ThemedSelect.vue  # 系统主题下拉控件视图
│   │   ├── url-state/
│   │   │   ├── codec/  # 短码编解码分片
│   │   │   │   ├── cesiumPose.ts  # Cesium 相机位姿编解码
│   │   │   │   └── positions.ts  # 经纬度/罗盘状态编解码（含共享位宽常量）
│   │   │   ├── appVersionQuery.ts  # 首页 URL ?v= 版本参数注入（幂等、replaceState）
│   │   │   ├── compassThemeCode.ts  # 五种罗盘主题 cid ↔ cs 主题编号共享映射
│   │   │   ├── crypto.ts  # URL 状态短码编解码入口（re-export codec/*）
│   │   │   ├── index.ts  # 路由与守卫
│   │   │   ├── querySyncScheduler.ts  # URL 参数逐帧合并写回调度器（request/flush/cancel；外部并发改动文件，本次仅补登记）
│   │   │   ├── urlConstants.ts  # URL 常量
│   │   │   ├── panelCodec.ts  # UI 面板位图 Base62 压缩编解码（1. 前缀 + 4-bit XOR 校验）
│   │   │   ├── panelPort.ts  # 面板 URL 恢复注册式端口（含懒挂载暂存补发）
│   │   │   ├── panelRegistry.ts  # UI 面板树状逻辑 ID、稳定 bit 槽位与互斥组 SSOT
│   │   │   ├── urlParamSanitizer.ts  # URL 占位参数清洗（s/loc/p/cs/ui 空值剔除）
│   │   │   ├── urlQueryReader.ts  # hash/query 参数统一读取
│   │   │   ├── useBasemapUrlMapping.ts  # 底图 URL 参数映射
│   │   │   ├── useMapViewUrlState.ts  # 地图视图 URL 状态（2D/3D 切换）
│   │   │   └── stores/
│   │   │       ├── usePanelUrlStore.ts  # UI 面板 URL 状态聚合与三阶段懒恢复队列
│   │   │       └── useUrlParamStore.ts  # URL 参数管理
│   │   ├── user/
│   │   │   ├── components/
│   │   │   │   ├── AdminControlPanel.vue
│   │   │   │   ├── AdminControlPanel.ts  # 后台面板实例层（页签导航 + 横向拖拽滚动 + 生命周期编排）
│   │   │   │   ├── admin/  # 管理后台页签子组件与共享样式（从 AdminControlPanel.vue 拆分）
│   │   │   │   │   ├── admin-panel-shared.css  # 作用域限定于 .admin-layout 的跨页签共享样式
│   │   │   │   │   ├── AdminAgentTab.vue  # LLM 参数与默认底图配置页签
│   │   │   │   │   ├── AdminDatabaseInsertForm.vue  # 数据表新增记录表单
│   │   │   │   │   ├── AdminDatabaseTab.vue  # 数据表浏览、分页搜索与行内/JSON 编辑页签
│   │   │   │   │   ├── AdminOverviewTab.vue  # 概览 KPI 与 L3 环境密钥状态页签
│   │   │   │   │   └── AdminSystemTab.vue  # 运营公告、联系方式与限额设置页签
│   │   │   │   ├── ApiKeysManagementPanel.vue
│   │   │   │   ├── ApiKeysManagementPanel.ts  # 密钥面板实例层（掩码显隐/复制/备份增删/默认 AI 配置）
│   │   │   │   ├── ApiManagementPanel.vue
│   │   │   │   ├── ApiManagementPanel.ts  # API 配额/统计面板实例层（用户配额、模型调用统计、调用日志分页排序、页签滚动定位）
│   │   │   │   ├── FloatingAccountPanel.vue
│   │   │   │   ├── FloatingAccountPanel.ts  # 账户面板实例层（开关/全屏、15s 轮询、会话时长递增、分页懒加载）
│   │   │   │   ├── PresenceVerificationModal.ts  # 疑似僵尸标签页真人验证模态实例层（30s 倒计时、提交期间冻结计时、点击触发 Turnstile presence_verify、提交挑战）
│   │   │   │   ├── PresenceVerificationModal.vue  # 疑似僵尸真人验证模态视图（不可关闭遮罩、倒计时/错误/成功状态）
│   │   │   │   ├── TurnstileWidget.ts  # 人机校验宿主（运行时公开配置；auto 发码内嵌门禁 update:ready/takeToken/reset；懒触发弹层打开预热脚本/配置）
│   │   │   │   ├── TurnstileWidget.vue  # 人机校验内嵌视图（发码按钮上方宿主、错误重试、触屏档；V3.7.39 移除全屏模态）
│   │   │   │   └── tabs/
│   │   │   │       ├── OverviewTab.ts  # 用户中心概览页实例层（从 OverviewTab.vue 抽取的 setup 状态与方法）
│   │   │   │       ├── OverviewTab.vue
│   │   │   │       ├── PreferencesTab.vue
│   │   │   │       ├── PreferencesTab.ts  # 用户偏好设置页实例层（主题、头像与偏好草稿同步）
│   │   │   │       └── SecurityTab.vue
│   │   │   │       └── SecurityTab.ts  # 账户安全设置页实例层（密码修改、邮箱换绑与验证码倒计时）
│   │   │   ├── composables/
│   │   │   │   ├── adminTableFormat.ts  # 表格纯函数（单元格格式化/高亮/定位键/CSV 构建）
│   │   │   │   ├── useAccountPreferences.ts  # 账户面板偏好草稿、主题切换与头像同步
│   │   │   │   ├── useAccountSecurityAndActions.ts  # 账户安全（密码重置/验证码/邮箱绑定）与登出操作
│   │   │   │   ├── useAdminSettings.ts  # 后台配置能力层（概览/公告/联系方式/底图/TTL/限额/限流）
│   │   │   │   ├── useAdminTable.ts  # 后台表格能力层（列表/分页/排序/搜索/行内编辑/增删/导出）
│   │   │   │   ├── useAuthIdentity.ts
│   │   │   │   ├── useTurnstile.ts  # 官方脚本加载、单次挑战控制器与发码内嵌门禁（销毁/超时/并发/令牌消费重建）
│   │   │   │   ├── useUserActivity.ts  # 前端真人交互与非侵入式 URL 变化追踪器（配合在线僵尸协同判定）
│   │   │   │   ├── useRealtimePresence.ts  # 僵尸验证挑战状态机与 Presence Beacon / Headers（R2-W3 拆分）
│   │   │   │   └── useRealtimeStats.ts  # SSE 在线统计（ticket + 指数退避 + auth 变化重连 + offline beacon + presence ping + 前后端协同僵尸验证/关闭确认）
│   │   │   ├── services/
│   │   │   │   ├── auth.ts  # 鉴权工具
│   │   │   │   ├── guestIdentity.ts  # 游客身份签发/续期（ensureGuestSession）与分享模式注入（V3.7.6）
│   │   │   │   ├── guestTokenStore.ts  # 游客身份签名 token 本地存储（叶子模块，X-Guest-Token 头来源）
│   │   │   │   └── sessionCommit.ts  # 登录会话统一出口（commitLoginSession/resetAuthSessionState，V3.7.7 收拢）
│   │   │   └── stores/
│   │   │       ├── useAuthStore.ts  # 鉴权状态
│   │   │       └── useUserPreferencesStore.ts  # 用户偏好（语言 SSOT：setLanguagePreference + 本机 key 优先远端）
│   │   ├── utils/
│   │   │   ├── abortManager.ts  # 请求中断管理器
│   │   │   ├── browserDownload.ts  # 浏览器下载触发工具（Blob / URL 两种模式）
│   │   │   ├── clipboard.ts  # 剪贴板工具（复制文本，降级 execCommand）
│   │   │   ├── datetime.ts  # 日期时间格式化单源（parseDateValue/formatDateTime/formatTimeShort/formatDateEpoch）
│   │   │   ├── themeTokens.ts  # 读取 CSS 主题令牌（SSR/Node 安全回退，R2-W4）
│   │   │   ├── defineResilientAsync.ts  # 异步组件韧性工厂（结构化骨架占位 + 线性退避重试 + 超时兜底；variant 选 panel/chat/cards/table/list，布局内联、观感走 skeleton.css）
│   │   │   ├── labelValidator.ts  # 标签校验
│   │   │   ├── mapDefaults.ts  # 跨域地图默认参数单源（DEFAULT_SEARCH_ZOOM/MAX_SEARCH_ZOOM）
│   │   │   ├── normalize.ts  # 二值标记规范化
│   │   │   ├── pathUtils.ts  # 路径工具
│   │   │   ├── tileRateLimitNotify.ts  # 瓦片 429 限流 toast（15s 防抖，OL/Cesium 共用）
│   │   │   ├── useMarkdownRenderer.ts
│   │   │   ├── viewScaleConverter.ts  # 兼容入口（再导出 viewScale/ 模块；旧 API 签名不变）
│   │   │   ├── viewScale/
│   │   │   │   ├── constants.ts  # 双引擎尺度系统常量（地球半径/容差/FOV 默认/相机高度与 OL zoom 边界，含兼容别名）
│   │   │   │   ├── index.ts  # viewScale barrel export
│   │   │   │   ├── constants-and-precision.ts  # 常量+浮点工具聚合（兼容入口）
│   │   │   │   ├── precision.ts  # nearlyEqual 浮点判定 + 负零归一化 + 边界钳制
│   │   │   │   ├── webMercator.ts  # EPSG:3857 zoom↔resolution + 纬度修正（groundResolution）
│   │   │   │   ├── openlayersScale.ts  # OL 尺度归一化（resolution 优先，zoom 推导兜底）
│   │   │   │   ├── cesiumScale.ts  # Cesium 解析模型（nadir/倾斜）+ 射线测量注入式封装 + 二分求解
│   │   │   │   ├── conversion.ts  # 高层转换：convertOlViewToCesium / convertCesiumViewToOl（UnifiedViewState）
│   │   │   │   ├── compat.ts  # 旧 API 兼容层（olZoomToCesiumHeight/cesiumHeightToOlZoom）
│   │   │   │   ├── mirrorFraming.ts  # 2D→3D 镜像取景口径：Cesium 长边视场角→垂直视场角 + 最小取景跨度（1000 m）下限
│   │   │   │   └── browserAdapter.ts  # 浏览器端射线测量适配（pickRay/globe.pick 注入）
│   │   └── weather/
│   │       ├── components/
│   │       │   ├── WeatherChartPanel.vue
│   │       │   ├── WeatherChartPanel.ts  # 天气图表面板实例层（气温趋势与风力仪表盘挂载）
│   │       │   ├── WeatherForecastTable.vue
│   │       │   ├── WeatherForecastTable.ts  # 天气预报表格实例层（多日昼夜天气与风向展示）
│   │       │   └── WeatherLiveCards.vue
│   │       │   └── WeatherLiveCards.ts  # 实时天气卡片实例层（温湿度、风力与更新时间展示）
│   │       ├── composables/
│   │       │   ├── charts/  # 图表规格与运行时分层（纯 option 构建 + 实例生命周期）
│   │       │   │   ├── layoutMetrics.ts  # 容器尺寸 → 字号/边距/仪表半径换算
│   │       │   │   ├── runtime.ts  # ECharts 懒加载、实例初始化/销毁、loading、resize 调度
│   │       │   │   ├── trendChart.ts  # 气温趋势图 option（白/夜双系列，纯函数）
│   │       │   │   └── windChart.ts  # 风力仪表盘 + 风级柱线 option（纯函数）
│   │       │   ├── useWeatherCharts.ts  # 装配层：refs + 运行时/布局/规格 组装与对外暴露
│   │       │   └── useWeatherData.ts  # 天气数据获取与派生
│   │       ├── stores/
│   │       │   └── useWeatherStore.ts  # 天气状态
│   │       └── utils/
│   │           ├── weatherRuntime.ts  # 天气图表运行时
│   │           └── weatherUtils.ts
│   └── ol/
│       ├── index.ts  # 路由与守卫
│       ├── adapter/
│       │   ├── index.ts  # barrel export
│       │   └── OpenLayersAdapter.ts  # 二维地图引擎适配器实现（实现 IMapEngineAdapter 协议）
│       ├── basemap/
│       │   ├── basemapSystem.ts  # 底图系统入口（barrel export）
│       │   ├── composables/
│       │   │   ├── basemapLayerFactory.ts  # 底图图层工厂（栅格/矢量瓦片自动识别 + source 类型安全挂载 applyBasemapSourceToLayer）
│       │   │   ├── vectorTileStyleAdapter.ts  # 矢量瓦片服务端样式适配器（ArcGIS root.json → OL StyleFunction，零依赖轻量实现）
│       │   │   ├── useBasemapLayerBootstrap.ts  # 底图图层初始化引导
│       │   │   ├── useBasemapSelectionWatcher.ts  # 底图选择监听
│       │   │   ├── useBasemapStateManagement.ts  # 底图状态管理
│       │   │   └── useBasemapSwipe.ts  # 卷帘对比
│       │   ├── constants/
│       │   │   ├── basemapResolver.ts  # OL 图层配置工厂（createLayerConfigs：定义 → OL source，经 createOlSource；继续向 catalogProjection 发布投影）
│       │   │   └── index.ts  # barrel export（新类型/聚合/getDescriptorById/resolveTileUrl/预设）
│       │   ├── loaders/  # OL 瓦片源构建（按 TileLayerDefinition.method 分支）
│       │   │   ├── createOlSource.ts  # OL 瓦片源工厂（XYZ/WMTS/TileWMS/VectorTile/OSM/custom + prioritize/withSkipHighResTile/非标准适配器）
│       │   │   └── nonStandardAdapters.ts  # 非标准 XYZ 适配器表（Maps-for-Free 等，OL 引擎侧专属）
│       │   └── resilience/
│       │       └── useBasemapResilience.ts  # 底图熔断回退（超时/错误自动切换）
│       ├── components/
│       │   ├── AdministrativeDivisionPanel.vue
│       │   ├── AdministrativeDivisionPanel.ts  # 行政区划面板实例层（省市区树检索、面包屑与边界定位）
│       │   ├── AdministrativeDivisionTreeNode.vue
│       │   ├── AdministrativeDivisionTreeNode.ts  # 行政区划树节点实例层（递归展开、层级徽标与双击聚焦）
│       │   ├── administrativeDivisionSearch.ts  # 行政区划跨级搜索防抖调度器（AbortController 中止过期请求 + lng,lat 坐标解析）
│       │   ├── DrawPanel.vue
│       │   ├── DrawPanel.ts  # 2D 绘制面板实例层（几何类型选择、样式联动与撤销清空）
│       │   ├── LogMonitor.vue
│       │   ├── LogMonitor.ts  # 日志监控实例层（SSE 流式接收后端日志，rAF 批量冲刷 + 超限裁剪，断线 3s 自动重连、按级别着色）
│       │   ├── MapContainer.vue  # OL 地图容器（底图/图层/绘制/测量/启动任务）。**跨引擎契约**：`urlSyncEnabled` prop 控制是否随 moveend 写回 URL（引擎切换窗口内由父级置 false 冻结）；`isStartupViewSettled()` 暴露「启动恢复已完成且无动画/交互」判据，是 OL→Cesium 换算取实时视图的唯一前提（未稳定须改用 URL 语义参数，否则读到默认 zoom 4 或动画插值）
│       │   ├── MapContainer.ts  # OL 地图容器实例层（图层/底图/绘制/测量/视图状态导出）
│       │   ├── MapControlsBar.vue  # 地图控件栏（缩放/旋转/重置）
│       │   ├── MapControlsBar.ts  # 控件条实例层（坐标格式化/编辑/复制、缩放显示、主页单击双击）
│       │   ├── MapDownloader.vue  # 底图下载器（框选范围 + 双模式：指定分辨率 / 指定瓦片层级 + 任务提交；进度坞与配额提示）
│       │   ├── MapDownloader.ts  # 下载器实例层（配额估算/底图预设解析/倒计时/可视化传输）
│       │   ├── MyDownloadTasks.vue  # 我的下载任务列表（查看/取消/下载）
│       │   ├── MyDownloadTasks.ts  # 下载任务列表实例层（状态轮询、取消任务与文件下载）
│       │   ├── MapSwipeController.vue  # 卷帘对比控制器
│       │   ├── MapSwipeController.ts  # 卷帘对比控制器实例层（分屏分割位置与图层同步）
│       │   ├── MeasurePanel.vue  # OL 测量子面板（2D：测距/测面；3D 由 CesiumDrawMeasurePanel 接管）
│       │   ├── MeasurePanel.ts  # 2D 测量子面板实例层（测距/测面激活与单位切换）
│       │   └── SpatialAnalysisPanel.vue
│       │   └── SpatialAnalysisPanel.ts# 空间分析实例层（8 类工具参数与可运行判定）
│       ├── composables/
│       │   ├── useMapBasemapPipeline.ts  # OL 底图 URL 映射、状态管理、Token 池轮转、熔断回退与卷帘装配管线
│       │   ├── useMapBootstrap.ts  # OL Map 初始化、视图 URL 恢复与销毁生命周期
│       │   ├── useMapContainerActions.ts  # OL 地图容器动作派发（底图、图层、定位、导出；exportUserLayerFor3D 跨引擎源数据快照）
│       │   ├── useMapDrawingActions.ts  # OL 绘制/测量工具切换与几何结果回调
│       │   ├── useMapEventHandlers.ts
│       │   ├── useMapInteractionPickers.ts
│       │   ├── useMapLayerAndRoutePipeline.ts  # OL 受管矢量图层、要素序列化/高亮、CRS 转换、路径渲染与空间分析管线
│       │   ├── useMapState.ts  # 2D 地图状态（URL 同步/图层切换/视图动画编排）
│       │   ├── useMapStateHelpers.ts  # 纯工具（debounce/参数解析格式化/默认底图序号）
│       │   ├── useMapDecorations.ts  # 地图装饰图层（经纬网 + 中心点标记）
│       │   ├── tileGridMath.ts  # 标准 XYZ 瓦片网格纯计算（索引范围/投影与地面分辨率/标签/tileCenterLonLat 瓦片中心经纬度，零 OL 依赖）
│       │   ├── waybackTileStatus.ts  # Wayback 瓦片版本与真实拍摄元数据探测（优先主后端 tile-info，失败回退 CF Worker /api/wayback/resolve）
│       │   ├── useMapTileGridOverlay.ts  # 瓦片网格实时可视化（OL 矢量网格 + z/x/y 与 m/px 标签 + HUD；Wayback 瓦片查询展示上线版本、真实拍摄日期、来源/分辨率/精度及变更期数）
│       │   ├── useMapBasemapInstances.ts  # 2D 底图图层实例管理（按需挂载源、显隐/ZIndex 刷新与隐藏层清理）
│       │   ├── useMapSwipe.ts
│       │   ├── useMapUIEventHandlers.ts
│       │   ├── useRightDragZoom.ts
│       │   ├── useRuntimeMapTokenPool.ts
│       │   └── useSharedEntryResolver.ts
│       ├── constants/
│       │   └── mapStyles.ts  # 地图样式常量
│       ├── data-import/
│       │   ├── importTransaction.ts  # OL 逐数据集查询/表达/场景/记录补偿与共享归档 Blob 引用计数
│       │   ├── composables/
│       │   │   └── useLayerDataImport.ts  # 导入主入口（串行闸门/格式分派/图层登记）
│       │   ├── raster/
│       │   │   ├── geotiffOverviewSource.ts  # 无金字塔 GeoTIFF 虚拟多级金字塔 DataTile 数据源（避免 OL 缓存抖动全幅渲染）
│       │   │   ├── nonGeorefTiffLayer.ts  # 无坐标参考 TIF 兜底落图
│       │   │   ├── rasterLayerFactory.ts  # 受管 GeoTIFF 图层构造（波段合成/拉伸/登记）
│       │   │   ├── rasterStatistics.ts  # 初始色带统计分窗采样预算，估计范围不裁掉真实极值
│       │   │   └── rasterSamplers.ts  # 栅格采样/投影换算/geotiff 源与 Worker 池缓存
│       │   └── vector/
│       │       ├── cooperativeGeoJson.ts  # 每 256 要素转换/让步，保留投影、属性与顺序并检查取消
│       │       ├── kmlStyleAdapter.ts  # 原生 KML 样式基线与中立来源 sidecar 桥接（≥1000 要素走原生样式惰性来源路径）
│       │       ├── kmlTextHelpers.ts  # KML 命名空间归一/绘制顺序/要素解析
│       │       └── vectorImportPipeline.ts  # 矢量单文件解析入库 + dispatch 逐包入库（JSON/ZIP 分支识别 3D Tiles 根文件并提示切换三维视图，V3.7.38）
│       ├── drawing/
│       │   ├── composables/
│       │   │   ├── useAdvancedDrawing.ts
│       │   │   ├── useDrawingFeatureStyle.ts
│       │   │   ├── useDrawMeasure.ts  # 绘制测量功能（点/线/面/测距/测面）
│       │   │   ├── useGeometryEdit.ts
│       │   │   └── useOwnedOverlayRegistry.ts  # 测量临时 Overlay 所有权登记与定向清理
│       │   ├── geometry/
│       │   │   └── drawingGeometryUtils.ts  # 绘制几何工具函数
│       │   └── registry/
│       │       └── drawingToolRegistry.ts  # 绘制工具注册表
│       ├── layer/
│       │   ├── zIndexBands.ts  # zIndex 显示带 SSOT（层序：注记瓦片 LABEL 150 < 数据几何 DATA 200 < 数据标注 DATA_LABEL 700；含 allocateBasemapZIndex 按可见底图项做带内分配；托管层 geometry+label 双层）
│       │   ├── components/
│       │   │   ├── AttributeTable.vue  # 属性表（引擎无关，挂在 HomeView 唯一实例；排序/字段配置/统计/导出/列宽拖拽；readonly 供 3D 无回写通道时禁改值删要素）
│       │   │   ├── AttributeTable.ts  # 属性表实例层（虚拟滚动/面板拖拽八向缩放/单元格编辑/多选高亮）
│       │   │   └── LayerControlPanel.vue
│       │   │   └── LayerControlPanel.ts  # 面板实例层（锚定/右键菜单/拖拽排序/触摸长按/检索转发）
│       │   ├── composables/
│       │   │   ├── useBasemapCatalog.ts  # 底图目录与历史影像
│       │   │   ├── usePlaceSearch.ts  # 地名联想搜索（防抖 + 请求中断 + 下拉高亮）
│       │   │   ├── useRouteStepTour.ts  # 导航步骤逐步演示状态机（自动顺序推进、倍速与自适应时长、暂停/继续/跳转/销毁令牌）
│       │   │   ├── useCreateManagedVectorLayer.ts  # 托管矢量图层装配（几何+标注双层；≥1000 要素且样式可等价表达时走 WebGL GPU 通道；KML/KMZ 默认关闭标注）
│       │   │   ├── useDeferredUserLayerApis.ts
│       │   │   ├── useLayerContextAndDrag.ts  # 图层面板右键菜单、透明度、URL 子菜单与桌面/触屏拖拽排序
│       │   │   ├── useLayerControlHandlers.ts
│       │   │   ├── useServiceFeatureIdentify.ts  # 在线服务要素点查（R2-W3 拆分，按需异步加载）
│       │   │   ├── compassIdentifyGuard.ts  # 罗盘点击让路纯判据（R2-W3 拆出避免静态拉入点查链路）
│       │   │   ├── useLayerCustomWmsAndSearch.ts  # 自定义 WMS/WMTS/XYZ 图源加载、能力探测与地点检索转发
│       │   │   ├── useLayerCrsRedeclare.ts  # 图层「重设源坐标系」：按快照原始数值重新投影并替换要素（与 toggleLayerCRS 的 GCJ-02 偏移换算职责分离）
│       │   │   ├── useLayerManagerAnchor.ts  # 图层管理器浮层锚定、ResizeObserver 与图层搜索过滤
│       │   │   ├── useLayerPanelExpand.ts  # 图层面板折叠与双帧展开骨架状态机
│       │   │   ├── useManagedLayerRegistry.ts  # 托管图层注册、查询源与要素查询（过滤 _/$/portrayal_* 内部属性）
│       │   │   ├── useTileHDRendering.ts
│       │   │   ├── useUserLayerActions.ts
│       │   │   ├── useUserLayerApiFacade.ts
│       │   │   ├── useUserLayerExtentOverlay.ts  # 用户图层范围高亮框覆盖层
│       │   │   ├── useUserLayerRasterActions.ts  # 用户栅格图层色带/拉伸/NoData 动作
│       │   │   └── useUserLayerStyleAndMeasure.ts  # 用户图层样式面板与几何量算动作
│       │   ├── feature/
│       │   │   ├── useLayerGeometryMeasure.ts  # 几何量算适配器（OL 投影→WGS-84，复用 common 算法）
│       │   │   ├── useManagedFeatureHighlight.ts
│       │   │   ├── useManagedFeatureOperations.ts
│       │   │   └── useManagedFeatureSerialization.ts  # 要素快照序列化（剔除 _/$/portrayal_* 内部属性，markRaw 隔离响应式）
│       │   └── style/
│       │       ├── useManagedLayerStyle.ts  # 托管图层表达漏斗（Canvas/WebGL 双通道；非 replace 且无 sourceStyles 时原生样式转 GPU 属性、指纹跳过无关全量重算、单要素状态刷新；标注整层判据与视口预算（有规则/要素覆盖时不粗筛））
│       ├── routing/
│       │   ├── components/
│       │   │   ├── RoutePlannerPanel.vue  # 路线规划统一面板（驾车/公交/步行/骑行四段交通方式、起终点交换、驾车途经点编辑器、按「方式×数据源」的偏好与高德专属参数（车辆类型/轮渡/限行号牌/避让区域/出发日期时刻与清空）、候选方案与去重标签、摘要与分腿步骤）
│       │   │   ├── RoutePlannerPanel.ts  # 路线面板实例层（手动点击规划、高德/天地图可选（默认高德）、偏好随方式/数据源回落、候选方案标签消歧、途经点/避让区域/号牌/出发时间校验与透传、单条在途请求 + 取消/超时、步骤定位与悬停预览、文案注入）
│       │   │   └── MapPointPickerCard.vue  # 地图点选卡片（起点/终点/途经点选择）
│       │   │   └── MapPointPickerCard.ts  # 取点卡片实例层（起终点联想搜索 + 选择回填）
│       │   │   ├── RouteWaypointEditor.vue  # 驾车途经点编辑卡片（已添加列表与顺序调整、搜索联想与地图选点添加）
│       │   │   └── RouteWaypointEditor.ts  # 途经点编辑实例层（usePlaceSearch 复用、地图选点与逆地理回填、上限守卫、change 事件上抛）
│       │   ├── model/
│       │   │   └── routePlan.ts  # 与引擎/服务商无关的路线规划模型（RoutePlan/legs/steps/traffic/stops/waypoints、RoutePreferenceId 与「方式×数据源」偏好表、polygonAreaKm2 面积预检 + 坐标去重与汇总工具）
│       │   ├── renderers/
│       │   │   ├── useRouteInputOverlay.ts  # 路线输入叠加层（非 TOC 双层实时全量渲染途经点、已添加避让区域与绘制草稿顶点/边线/面 + 区域定位）
│       │   │   ├── useRouteRendering.ts  # 路线绘制入统一符号系统（业务要素写入托管 route 图层，StyleDocument + applyManagedLayerStyle + bindOlPresentation，重绘保留用户定制）
│       │   │   └── useRouteStepInteraction.ts  # 步骤激活与悬停定位（独立临时高亮层 + 逐步演示蓝白光标 RAF 沿线插值动画，支持 pauseCursor/clear）
│       │   ├── services/
│       │   │   ├── amapDirection.ts  # 高德路径规划（走后端代理；10~20 全 11 项多方案策略、waypoints/avoidpolygons/province/number/roadaggregation/date/time/cartype/ferry/nightflag 透传、path.strategy 方案标签，GCJ-02→WGS-84；单前缀 404 静默回退旧双前缀并缓存/双向自恢复，旧路径 strategy 自动回落 0..9）
│       │   │   ├── routePlanner.ts  # 规划编排（指定 provider 严格单源不静默切换；未指定时高德优先 → 天地图降级；取消不重试）
│       │   │   └── tiandituDirection.ts  # 天地图路径规划（驾车 style 0/1/2 + mid 途经点 + 分段道路名与空结果取线守卫，公交 linetype 位掩码多组与 resultCode 映射、平行替代线/分钟耗时/换乘段/负值消毒；骑行抛不支持）
│       │   └── utils/
│       │       ├── driveXmlParser.ts  # 驾车路线 XML 解析（simple 分段含 streetNames/linkStreetName 道路名与 status 错误码）
│       │       ├── planCardLabels.ts  # 候选方案卡片标签消歧纯函数（重复策略标签按唯一胜出者 + 全局指标 + 独有主干道路名拆分，公交展开摘要，最终唯一性兜底）
│       │       └── routePlanFeatures.ts  # RoutePlan → 干净业务要素（leg/traffic/arrow/via/stop/waypoint/start/end + arrowRotations + stepGeometries + 视野适配）
│       ├── search/
│       │   ├── components/
│       │   │   └── LocationSearch.vue  # 地点搜索组件
│       │   │   └── LocationSearch.ts  # 地名搜索实例层（默认高德/防抖/服务源胶囊切换/分页/配额反推/选中折叠失焦/捕获阶段外部收起/再聚焦展开/一键清空）
│       │   ├── composables/
│       │   │   ├── aoiFeatureHelpers.ts  # 搜索 AOI 纯工具（环闭合/属性清洗/中心点解析）
│       │   │   └── useMapSearchAndCoordinateInput.ts  # 地图搜索与坐标输入（AMAP AOI 落图工厂）
│       ├── services/
│       │   ├── portrayal/  # OpenLayers 表达编译、托管图层绑定、项目编解码与模板实景预览
│       │   │   ├── olDistrictStyle.ts  # 行政区缓存样式与缩放分桶（统一配方与短色值解析）
│       │   │   ├── olLayerLabelOverlay.ts  # 栅格/在线源图层名伴随矢量层，与 owner 范围/显隐/透明度/移除联动
│       │   │   ├── olPresentationBinding.ts  # OL 托管图层绑定统一表达端口（能力字段过滤 _/$/portrayal_* 内部属性）
│       │   │   ├── olPresentationCompiler.ts  # 中立符号/文本 → OL Canvas Style / WebGL FlatStyle 编译（nativeOlStylesToSymbol 原生样式转 GPU 字段，GLSL 安全属性名）
│       │   │   ├── olPresentationProject.ts  # OL 项目几何与表达快照编解码
│       │   │   └── olTemplateShowcase.ts  # OpenLayers 10 9+4 制图模板实景渲染与 TOC 注册
│       │   ├── DistrictManager.ts  # 行政区划管理器
│       │   └── olRemoteServiceAdapter.ts  # 在线服务注册表 → OL 渲染适配器（WMS/WMTS/MVT/XYZ/ArcGIS；WMTS 每子层独立 Source、显隐/排序与请求清理）
│       ├── spatial-analysis/
│       │   └── composables/
│       │       ├── useDistrictManager.ts
│       │       └── useSpatialAnalysis.ts  # 空间分析功能（缓冲区/叠加/泰森等）
│       ├── startup/
│       │   ├── useStartupTaskScheduler.ts  # 启动任务调度器
│       │   ├── useStartupUrlRestoreGuard.ts  # URL 状态恢复守卫
│       │   └── useStartupViewResolver.ts  # 视图状态解析
│       ├── stores/
│       │   └── useOlMeasureStore.ts  # 2D 测量结果（Agent get_measure_result 数据源）
│       ├── tile-source/
│       │   ├── autoTileSource.ts  # 服务类型自动检测与创建编排器（打破 wmtsSource ↔ xyzSource 环）
│       │   ├── index.ts  # barrel export
│       │   ├── tileLifecycle.ts  # 瓦片生命周期（AbortController 中断）
│       │   ├── tileSourceAdapters.ts  # 非标准瓦片源适配器
│       │   ├── types.ts  # 类型定义
│       │   ├── urlUtils.ts  # URL 工具函数
│       │   ├── wmsSource.ts  # WMS 源工厂
│       │   ├── wmtsSource.ts  # WMTS 源工厂（自动识别 capabilities）
│       │   └── xyzSource.ts  # XYZ 源工厂
│       └── utils/
│           ├── amapRectangle.ts  # 高德矩形范围解析
│           ├── attributeTableCsv.ts  # 属性表 CSV 导出（RFC4180 转义 + BOM + 下载）
│           ├── useCoordinateSystemConversion.ts
│           └── biz/
│               └── index.ts  # 路由与守卫
├── locales/
│   ├── core/  # 同步核心语言包（首屏 chunk；按语言分片）
│   │   ├── en-US.ts
│   │   ├── index.ts  # coreMessages 聚合
│   │   └── zh-CN.ts
│   ├── en-US.ts  # 英文语言包入口（合并 en-US/* 命名空间分片）
│   ├── en-US/
│   │   ├── account.ts
│   │   ├── admin.ts
│   │   ├── cesium-basic.ts
│   │   ├── cesium-module-1.ts
│   │   ├── cesium-module-2.ts
│   │   ├── misc.ts
│   │   ├── portrayal.ts
│   │   ├── search-shell.ts
│   │   └── ui.ts
│   ├── zh-CN.ts  # 中文语言包入口（合并 zh-CN/* 命名空间分片）
│   └── zh-CN/
│       ├── account.ts
│       ├── admin.ts
│       ├── cesium-basic.ts
│       ├── cesium-module-1.ts
│       ├── cesium-module-2.ts
│       ├── misc.ts
│       ├── portrayal.ts
│       ├── search-shell.ts
│       └── ui.ts
├── router/
│   ├── index.ts  # 路由与守卫
│   └── lazyHomeViewLoader.ts  # HomeView 二段式懒加载
├── utils/
│   ├── chunkLoadRecovery.ts  # V3.7.48：发版后旧分片 404 / 动态导入失败的受保护整页恢复（vite:preloadError + router.onError，sessionStorage 30s 防循环）
│   └── mobileViewportLock.ts  # V3.7.40：移动端整页双击/双指/iOS gesture 缩放锁，保留地图与表单手势
└── workers/
    ├── jsonWorker.ts  # 大 GeoJSON/CZML/GLB 元数据解析，完成或取消即终止
    └── shpjs.d.ts  # shpjs 第三方模块类型垫片
```

> 注：`frontend/src/` 之外的 `frontend/scripts/` 存放构建辅助脚本（如 [bundle-shaders.mjs](../../frontend/scripts/bundle-shaders.mjs)：将体积云 Shaders/ 真源打包为 lib/shaders/bundledShaders.js 并同步 public 镜像，已由 vite.config 求值期自动调用——dev/build 全覆盖；`--check` 模式供 CI 与本地校验；[build-with-base.mjs](../../frontend/scripts/build-with-base.mjs)：注入 base 路径构建；[check-basemap-catalog.mjs](../../frontend/scripts/check-basemap-catalog.mjs)：预设数量/编号契约；[check-layer-definitions.mjs](../../frontend/scripts/check-layer-definitions.mjs)：定义 order/id/配对/枚举门禁；[check-basemap-migration.mjs](../../frontend/scripts/check-basemap-migration.mjs)：迁移定义等价校验；[reset-vite-cache.mjs](../../frontend/scripts/reset-vite-cache.mjs)：清 `node_modules/.vite` 后 `vite --force` 启动，用于源文件重命名后的旧模块图残留），不属于本树扫描范围，改动时仍需保持与本文件注释一致。`frontend/.nvmrc`（24）与 `package.json` 的 `engines.node`（`>=24 <25`）/`packageManager`（`npm@11.18.0`）统一 CI 与本地 Node/npm 版本，CI 安装统一 `npm ci`；`frontend/vite.config.ts` 在构建/启动前校验已安装 vite/rolldown/terser 与 `package-lock.json` 一致，防止陈旧 `node_modules` 造成分包漂移。`frontend/tests/ogc/` 存放 OGC 服务合规单测（`getFeatureInfo.test.ts`：WMS 1.1.1/1.3.0 GetFeatureInfo URL 契约与 I/J 像素换算）；`frontend/tests/url-state/` 存放 URL 同步与编号回退单测（`querySyncScheduler.test.ts`、`useCesiumUrlTrackingRealtime.test.ts`、`useMapStateRealtime.test.ts`、`hiddenBasemapUrlFallback.test.ts`）；`frontend/tests/version-check/` 存放版本数字分段比较单测（`useAppVersionCheck.test.ts`：9 vs 17 回归）；`frontend/tests/raster/` 存放栅格渲染与 NoData 单测（`rasterNodataStyle.test.ts`：NoData 规格解析/命中判定/数据类型值域/单波段色带掩膜/多波段表达式；`cesiumRasterAlpha.test.ts`：三维 alpha 波段读取与 NoData 掩膜、`setNoData` 元数据回写契约；`rasterColorRamp.test.ts`：色带注册表/插值/默认色带识别（锁眼默认黑白）/GLSL 合法性）；`frontend/tests/map-view/` 存放地图视图工具单测（`coordinateFormatter.test.ts`：坐标格式化/解析往返与越界拒绝，2026-12-18 审计批新增）；`frontend/tests/agent-config/` 存放流式模式相关单测（`streamPolicy.test.ts`：四态两层解析——default 继承管理员 / 显式覆盖 / 端点判定；`adminAgentConfigPayload.test.ts`：`apiAdminUpdateAgentConfig` 载荷白名单回归——`stream_mode` 必须转发并归一、未提供不凭空出现、未知字段仍丢弃、旧 `stream` 兼容）；`npm test` 由 Vitest 执行。

本批测试：frontend/tests/auth/turnstile.test.ts（挑战生命周期与载荷）、authLazyBoundary.test.ts（认证门面无 HTTP 初始化副作用、并发加载与错误透传）；frontend/tests/ogc/remoteSublayerRendering.test.ts（双引擎子层请求/透明度/顺序/删除）；frontend/tests/url-state/homeEngineSwitch.test.ts（真实切换编排与输入选择）；frontend/tests/ui/uiPrimitives.test.ts 补全屏、模态、弹层与 toast 的层级契约；frontend/tests/cesium/exportLayerGeoJson.test.ts（V3.7.32 3D 无头 GeoJSON 导出闭环与不支持类型守卫）。

本批新增/增强回归：`frontend/tests/basemap/basemapAdapterBinding.test.ts`（两引擎切换与失败结果）；`frontend/tests/georef/georefPromptPresets.test.ts`（8 个方向双语键与占位符）；`frontend/tests/cesium/exportLayerGeoJson.test.ts`（billboard 点、内洞/岛与非法几何）；`frontend/tests/layer-tree/tocTabState.test.ts`（真实 Vue 模板页签往返保留 CRS、扫描结果和样式，下载页仍按原生命周期卸载）；`frontend/tests/layer-tree/tocExtentCommand.test.ts`（TOC 导出类命令分派与 SidePanel 事件转发回归：`export-extent-layer` 不被误判为 CSV、真实 CSV 命令仍正确、子菜单容器空事件、未知 `export-*` 不兜底；SidePanel emits 契约声明与模板向上转发）。

`frontend/tests/basemap/basemapPanelBinding.test.ts`：下载/影像面板真实实例方法回归，覆盖订阅即对齐、切换失败恢复、引擎未就绪不下发。

`frontend/tests/layer-tree/styleEditableTargets.test.ts`（V3.7.33）：样式页签编辑目标枚举回归——空 TOC 无虚拟 `绘制图形 (0)` 占位、树节点深度优先收集与栅格/路线/在线服务排除、真实绘制图层只以 TOC 节点 id 入列表。`domains/common/layer-tree/stores/layer/layerHelpers.ts` 的 `collectStyleEditableLayerNodes` 是该判据的唯一实现。

`frontend/tests/layer-tree/b3FollowRepro.test.ts`（V3.7.33）：B3 编辑目标换选跟随回归——组件级构造 `TOCTreeItem.Instance` 断言点图层名（`handleLabelClick`）对 layer 节点发出 `layer-selected`、folder 节点不发出；store 级断言 `activeTocLayerId` 从建筑切湖泊后 `selectedEditLayerId` 跟随。`components/TOCTreeItem.ts` 的 `handleLabelClick` 是「点名字」入口的唯一实现（`.row-label` 的 `@click.stop` 使点击不走父级 `handlePrimaryClick`）。

`frontend/tests/layer-tree/cesiumTocSelection.test.ts`（V3.7.33）：Cesium TOC 动作透传回归——`handleCesiumLayerTreeAction` 对 `layer-selected`（含 `cesium:` 与 2D 节点）返回 `false` 交回通用分发器使样式页编辑目标跟随，`view-layer` 仍由 Cesium 域消费并 `flyTo`。`domains/cesium/layers/toc-adapters/cesiumTocActions.ts` 是该分流唯一实现。

`styleEditableTargets.test.ts` 另含双引擎枚举回归：`useLayerStore.styleEngine` / `setStyleEngine` 按当前视图（`is3DMode`←URL `view=`）过滤 `editableLayers`（2D 只列 2D、3D 只列 `cesium:` 前缀），并验证切换引擎时清理跨引擎残留的编辑目标与活动层。

`frontend/tests/portrayal/`：`corePresentation.test.ts`（覆盖/规则/安全/图例）、`servicePresentation.test.ts`（事务/代次/预览/能力）、`olPresentation.test.ts`（真实OL编译/状态/属性缓存）、`cesiumPresentation.test.ts`（真实Entity动态来源/描边/高程/材质隔离）、`cesiumRegistry.test.ts`（测量所有权/稳定ID/完整项目CZML）、`projectAndEditor.test.ts`（几何/注记/稀疏表单）、`crossEngineAndAsyncEditor.test.ts`（跨引擎/异步切层/mixed）、`agentPresentation.test.ts`（AI命令全链）、`kmlPresentation.test.ts`（来源保真）、`kmlStyledExport.test.ts`（带样式导出/颜色AABBGGRR/sidecar无损往返/样式去重/Node降级）、`geojsonStyleExchange.test.ts`（GeoJSON simplestyle 与 webgisPresentation 导出导入往返/土地利用 class 唯一值/耕地地块逐色唯一值/超过 256 色兜底）、`renderingRegressions.test.ts`（ENU/贴地/缓存/native动态）、`symbolTemplates.test.ts`（独立模板任务）、`defaultLabelsOff.test.ts`（新建图层标注默认关闭：模板不泄漏enabled/随机缺省关闭/显式开启与导入保持）、`labelTextFallback.test.ts`（属性标注优先级、图层级可标注属性判据与兜底开关）、`olLayerNameLabels.test.ts`（OL 混合图层不误兜底/整层无标注属性回退/KML 关闭态早退/绘制与影像服务重命名联动）、`cesiumLayerNameLabels.test.ts`（Cesium 混合图层无值要素不生成标签/整层无属性兜底/关闭态零标签实体与重建/单锚点重命名联动）、`performance.bench.ts`（固定1k/10k CPU基准，独立bench运行）。

Cesium 帧调度回归：`frontend/tests/cesium/renderGovernance.test.ts`（连续渲染租约按 Viewer 捕获且幂等释放、相机刷新合并/移动结束立即刷新、隐藏时暂停、动态标签才订阅时钟并随 owner/active 生命周期解绑）；`navigationRenderSubscriptions.test.ts` 覆盖内嵌罗盘/比例尺 postRender listener 在 destroy 后移除。

Cesium 贴地与预算回归：`frontend/tests/cesium/terrainGroundPlacement.test.ts`（XYZ 高程 Property 精确往返、缺省值/CallbackProperty identity、有效 0m Terrain 样本、旧 provider 与 600 Entity 分批取消）；`frontend/tests/cesium/resourceBudget.test.ts`（Cesium 1.146 tileset profile、覆盖优先、旧无效字段移除与其他调用参数保留）；`frontend/tests/portrayal/groundPlacementStyleReplay.test.ts`（TOC 样式重放与源高程恢复兼容）。

V3.7.36 Cesium 贴地与体积云回归：`frontend/tests/cesium/tilesetTerrainConform.test.ts`（逐顶点贴合启用判据、ENU 网格位移/行主序/钳位、空洞补齐、GLSL 位移方向与无上下文回退）；`tilesetTerrainFitSafety.test.ts`（足迹四角探测、残差跨度/覆盖率拒绝、视野估算不静默回退、跨日界线区域、256 点采样预算）；`cloudRenderBudget.test.ts`（三档 V3.7.35 观感取值、像素预算高 DPR 降采样、自适应预热/迟滞/背景暂停、预设保留目标帧率与开关）；`cloudShadowSync.test.ts`（WebGL2 状态隔离与还原、偏移阈值云影刷新、时钟冻结重绘、太阳基缓存与相机位移重绘、地形偏移一致性、blit 失败恢复）；`cloudIntegrationLifecycle.test.ts`（取消/重开/迟到实例回收、光晕并发去重与失败隔离、参数应用失败清理）；`cloudLutCleanup.test.ts`（LUT 分配失败逐个回收）；`cloudFactoryCleanup.test.ts`（管线 init 失败销毁半成品）；`cloudPipeline.test.ts`（拆分/全分辨率 stage 切换不销毁 Aerial、原生天空仅地面云影 shader、分辨率目标尺寸、云层入口采样预算与近地平线云层可见性回归）。

终审新增 `frontend/tests/cesium/kmlSourceHeight.test.ts`：检查实际送入 SDK 的 KML Blob 保留 altitudeMode/gx:altitudeMode/extrude 与加载选项；不替代浏览器 KmlDataSource 解析。重复 fit、拉伸参考、reset/slider 竞态等回归在 2026-12-14 统一复核中已随全量 `vitest run`（80 文件 / 622 测试）通过；真实浏览器解析与 GPU/地形验收仍由调试链路继续。

统一导入实现与验收辅助：`frontend/scripts/devProxyRules.ts` 定义后端完整路径段代理，保留 `/tileset` 静态资源；`frontend/scripts/importPipelineRule.ts` 为 UI/app 入口提供禁止直连 SDK loader 或写入数据源的 ESLint 规则。二者属于源码树之外的工具，分别由 `frontend/tests/config/devProxyRules.test.ts` 与 `frontend/tests/data-import/entryGuard.test.ts` 验证。

统一导入回归：`frontend/tests/data-import/importPipeline.test.ts`（真实回执、逐项失败、提交与取消边界、迟到对象回收、定址输入、场景代次、有界摘要及脱敏）；`importFeedbackAndHealth.test.ts`（消息消费者回退、批次汇总、结构化错误优先、资源转交和健康跨场景隔离）；`gisIntake.test.ts`（活动引擎寻址与延迟获取）；`frontend/tests/ol/importPipeline.test.ts`（空 ID/未就绪、部分成功、归档资源引用与精确补偿）；`frontend/tests/cesium/importPipeline.test.ts`（样例 404、模型异步初始化、坐标续传、Blob/晚到资源和管理回执）；`frontend/tests/ogc/remoteImportPipeline.test.ts`（失败更新保留旧图层/元数据、双引擎 staging 与运行期事件注销）。

搜索结果标注例外：`frontend/tests/ol/searchResultLabels.test.ts`（搜索命中落图默认开启标注的性能例外：presentation label.enabled/field 与 sourceType、autoLabel 断言，防止源头治理误伤）。

大规模纯建筑 GPU 合批回归：`frontend/tests/cesium/extrudedBuildingBatch.test.ts`（200 栋纯面阈值判定、带孔多边形/MultiPolygon 合并缓冲与外法向、Uint16/Uint32 索引位宽、u_extrudeScale 0↔1 零重建瞬时切换、u_color/translucent 与 u_terrainOffset 更新、AttrLayerDataset 契约、loadGeoJSON 直走 Primitive 零 Entity、vectorGroundStrategy 与 cesiumPresentationBridge 协同）；`frontend/tests/cesium/buildingBatchInteractiveTerrainThematic.test.ts`（3D 射线棱柱求交/斜视遮挡/孔洞穿透/u_selectedFeatureIdx 高亮、vectorBatch 全几何拾取令牌与高亮还原、useCesiumBatchPicking 挂起/透传/InfoBox 转义、平原/丘陵 sampleTerrainMostDetailed 逐栋 baseHeight 与大跨度裙边防悬空及 stale 作废、用途/高度自动分类设色与 2D→3D 不覆盖、背面剔除与 batchId 保留）。

通用矢量合批与通视射线回归：`frontend/tests/cesium/vectorPrimitiveBatch.test.ts`（四层分流策略与 3D Tiles 推荐阈值、PointPrimitiveCollection/共享图集 BillboardCollection、GroundPolylinePrimitive/PolylineCollection 降级、GroundPrimitive 单色 uniform 与分类着色、异步就绪租约释放、混合图层双容器同步与销毁、detachEntityFromScene 清理 groundPrimitives、loadGeoJSON/loadSHP 合批路由、useCesiumLayerAdapter 统一批句柄与纯面手动升格拉伸）；`frontend/tests/cesium/visibilityAnalysisPrimitive.test.ts`（VisibilityAnalysis 射线走 PolylineCollection 零折线实体增删、pickFromRay 排除集合与 clear/destroy 清理）。

建筑白模导入样式：`frontend/tests/cesium/buildingImportOpaque.test.ts`（含高度属性建筑的拉伸体恢复不透明实体样式：高度键识别、确定性随机不透明 fill/stroke、presentation 结构保留、普通面数据不波及）。

落地页版本基线：`frontend/tests/config/appVersion.test.ts`（`config/appVersion.ts` 必须逐字等于构建期 `__APP_VERSION__`，杜绝第二份手写版本号；旧版本、同版本与非法候选均不得覆盖本地基线，只有更新的 URL `?v=` / 远端 / Worker / 缓存版本才被采用；`readUrlAppVersion()` 对缺省、非法与 `0.0.0` 退化值返回空串；`useLandingGithubAndVersion` 的首屏徽章 `heroVersion` 在退化构建下隐藏、页脚改走无版本号兜底文案）。

大数据导入回归：`frontend/tests/data-import/importProgress.test.ts`（阶段进度、流式取消、队列/输入锁与期限、批次真实计数）；`importActivity.test.ts`（遮罩/首屏生命周期隔离、未知进度与活跃任务保留）；`jsonReader.test.ts`（大 Blob Worker、终止与迟到回调）；`gisResourceBudget.test.ts`（逐项消费、取消及归档资源补偿）；`frontend/tests/ol/largeImportWork.test.ts`（分批要素与有界统计）；`nonGeorefRasterPreview.test.ts`（原范围、原始像元查询与多光谱显示波段）；`frontend/tests/cesium/largeImportResources.test.ts`（真实 Resource 克隆/派生、GLB 元数据切片及栅格预算）。

V3.7.37 标注/性能/跨引擎回归：`frontend/tests/georef/georefRestoreTimeout.test.ts`（坐标回注使用独立上传超时与上传/下载字节进度）；`frontend/tests/layer-tree/crossEngineImportMenu.test.ts`（TOC 导入到 2D/3D 能力菜单与事件、图层拖拽落点过滤、统一 loading 进度明细与 owner 隔离）；`frontend/tests/cesium/exportLayerGeoJson.test.ts`（跨引擎 GeoJSON 保留来源 Feature id 并剔除导出元信息，默认导出保持兼容）；`frontend/tests/portrayal/labelTextFallback.test.ts`（`portrayal_*` 内部属性不参与标注与图层名兜底）；`frontend/tests/portrayal/olPresentation.test.ts`（replace 策略不走原生 WebGL 快速路径、要素 `maxLabels` 覆盖不被图层预算粗筛误拒、WebGL 属性刷新与内部属性裁剪）。

V3.7.38 坐标回注扩展与 Wayback 查询回归：`frontend/tests/ol/tileGridWayback.test.ts`（Wayback 瓦片查询用标准 XYZ 瓦片中心经纬度换算）；`frontend/tests/georef/georefPromptPresets.test.ts`（新增 `{tw}/{th}` 占位符校验与真实地面尺寸插值）；`frontend/tests/georef/georefRestoreExtensions.test.ts`（`restore-vector` / `restore-3d` 端点、查询参数、长超时、multipart 安全与进度回调）；`frontend/tests/cesium/georefTilesetImport.test.ts`（本地 ZIP 解压后 `content.uri='model.glb'` 改写为 blob URL、georef 标记跳过白膜并保留原始材质、本地 `tileset.json` 同样识别 georef 并记 `georeferenced`，普通 tileset 仍走白膜）；`frontend/tests/cesium/tilesetTerrainFitSafety.test.ts` 新增回注产物锁定用例（`fitTilesetToTerrain` 不改 `modelMatrix` 且不采样地形、`refitTilesetToTerrain` 返回 `false`、策略返回 `georeferenced`）；`frontend/tests/data-import/amapVectorFetcher.test.ts`（高德坐标数学/五层解码/gzip 大帧/wiretype 容错/裁剪/去重/选择归一，含奇数长度坐标流不产出 NaN 回归）。

V3.7.40 批量回归：`frontend/tests/cesium/moduleResourceLoader.test.ts`（HUD 遮罩阶段/字节进度/取消/owner 隔离与同 owner 新会话接管、流式 Blob URL 下载与幂等释放、风场加载取消）；`frontend/tests/cesium/playerControllerFixes.test.ts`（朝向矩阵列主序无转置镜像、`animateWhilePaused` 集合层与主动切换不误判自然播完、地形三角网 +Y 法线与非有限高程清洗、`hasRealTerrain` 判定）；`frontend/tests/ui/mobileViewportLock.test.ts`（双击/双指/iOS `gesturestart`/`gesturechange` 拦截、地图与表单豁免、单指滚动放行、清理与 viewport 契约）；`frontend/tests/ol/locationSearchCollapse.test.ts`（高德默认服务源、短标签与距离格式化、选中结果自动折叠与失焦、保留关键词与本地缓存、再次聚焦/点击无感重展、捕获阶段 `pointerdown`/`focusin` 外部收起、Esc/折叠钮收起、提交与服务源切换、一键清空、清空后迟到响应不回填及模板/面板契约）。

2026-12-18 审计修复批次新增回归（V3.7.41 暂存区；全局验证待主代理统一执行）：`frontend/tests/map-view/coordinateFormatter.test.ts`（format_1/format_2 带符号十进制往返、越界坐标拒绝、DMS 带方向解析精度）；`frontend/tests/auth/client401Handling.test.ts`（axios 401 语义分层：密码错误不清会话、`SESSION_EXPIRED/SESSION_ERROR` 且凭据仍当前才 `markSessionExpired`、旧 token 401 跳过清理、`GUEST_TOKEN_REQUIRED` 游客不足不清理）；`frontend/tests/auth/agentStream401.test.ts`（Agent 原生 fetch 流式 401 同一语义 + `detail_code` 解析）；`frontend/tests/auth/preferencesRace.test.ts`（远端偏好迟到响应不回滚在途语言切换、保存响应不回滚新改动）；`frontend/tests/auth/quotaSnapshotCache.test.ts`（登录/重置/新游客清配额快照、代际隔离迟到在途响应）；`frontend/tests/agent-config/proxyCommittedOverrides.test.ts`（`committedProxyOverrides` draft-then-commit：草稿未保存不进请求、保存成功重建快照、保存失败不污染、恢复默认清空）；`frontend/tests/agent-config/mapCommandValidation.test.ts`（Agent 坐标 null/空串不折叠为 0）；`frontend/tests/agent-config/personalConfigSave.test.ts`（保存失败不切换模式/成功切换）；`frontend/tests/url-state/shareModeQueryNav.test.ts`（`/home?s=1` 纯 query 导航仍注入游客身份）；`frontend/tests/ol/basemapCircuitAutoFallback.test.ts`（熔断自动回退一次性标记不卡死后续手动切换）；`frontend/tests/ol/mapInteractionPickers.test.ts`（逆地理/公交/天气选点通道互斥）；`frontend/tests/basemap/overviewRuntimeTokenSync.test.ts`（概览图 token 轮换钩子注册/触发/注销）；`frontend/tests/cesium/switchBasemapResult.test.ts`（`switch_basemap` sink 返回语义 fail-closed：undefined/false/`{success:false}`/抛错均失败）；`frontend/tests/cesium/playerFlyState.test.ts`（`setFlying`/`onFlyChange` 回调）；`frontend/tests/cesium/compassTocOpacity.test.ts`（罗盘 imagery 记录透明度经 `setOpacity` 回写 compassStore）；`frontend/tests/cesium/heightMeshOpacity.test.ts`（GeoTIFF 高程网格透明度走 MaterialAppearance `color.a`，baseAlpha 不衰减）；`frontend/tests/compass/compassHitTestPolygon.test.ts`（多边形罗盘宫位按 `getBoundaryRadiusAtAngle` 真实边界求交：圆层回归、边中点、顶点、旋转、天池与盘外 null）；`frontend/tests/data-import/parserEncodingRegression.test.ts`（ArcGIS Web Mercator 纬度 −90 修正、投影 WKT 取 PROJCS 码、GBK KML 评分解码、CSV 引号内换行、DBF CP936 归一）；`frontend/tests/config/analyticsHashMode.test.ts`（51.la `hashMode: false` 静态回归）。

V3.7.43 修复与评审回归：`frontend/tests/map-view/viewScaleMirrorFraming.test.ts`（Cesium 长边视场角换算、最小取景跨度下限 1000 m、z=80.04 贴脸回归、镜像与二维视口跨度一致）；`frontend/tests/url-state/homeEngineSwitch.test.ts` 新增镜像真实视场角/下限/已有上下文不抬高用例；`frontend/tests/auth/preferencesGuestLocalOnly.test.ts`（游客偏好只存本机：不发 GET/POST、语言切换无 403 回写，账号 `guest_uid: ""` 仍同步）、`frontend/tests/auth/guestSessionDetection.test.ts`（账号空 `guest_uid` 不被误判游客）；`frontend/tests/auth/clientErrorLocalization.test.ts`（英文界面 ACCOUNT_REQUIRED 本地化 toast、未知码/纯文本 detail 保留原文、网络错误与 silent 静默）；`frontend/tests/ui/chatWelcomeRebuild.test.ts`（`isWelcome` 标记、历史中英文模板特征判定、全部会话欢迎语重建、真实对话不被覆盖）；`frontend/tests/cesium/blenderFrameCamera.test.ts`（全球范围矩形回退矩形适配、纯模型实体回退 `viewer.flyTo`、向下挤出 min/max 采样、portrayal 派生实体剔除）；`frontend/tests/cesium/importPipeline.test.ts` 新增 `flyToBoundingSphere` 提交后延迟定位用例；`frontend/tests/data-import/largeFileConfirm.test.ts` 新增多小文件仅 warning、拖拽目录 FileSystemEntry 只读元数据测体积、包装对象测量与坏条目容错用例；`frontend/tests/data-import/tabularCrsHeader.test.ts`（CRS 头不写入属性、歧义 CSV 阻断）；`frontend/tests/data-import/inputDisplayGuard.test.ts`（overlay 输入类型/后台任务护栏）；`frontend/tests/crs/crsEngineReviewFixes.test.ts`（WKT 顶层 AUTHORITY / WKT2 ID、引号内伪 ID 忽略、UTM zone 48N/48S、CRS:84 与 900913/102100/102113 归一、`+proj=` 保持大小写并可重投影、`isGeographicCrs`）；`frontend/tests/crs/shpPrjWktFallback.test.ts`（ESRI 权威码离线回退本地 WKT）；`frontend/tests/ol/locationSearchPlaceholder.test.ts`（搜索占位/服务源 own computed）；`frontend/tests/ol/largeFileConfirmDispatch.test.ts`（归档不重复确认/直传确认/取消回 idle）；`frontend/tests/layer-tree/coordinatePasteParsing.test.ts`（DMS 方位词不吞下一坐标）；`frontend/tests/ui/landingVersionSourceOrder.test.ts`（URL `?v=` 只读候选与缓存/README 不回退）。

2026-12-20 移动端图层切换器展开骨架修复回归（归入 V3.7.44）：`frontend/tests/ui/layerControlPanelExpandSkeleton.test.ts`（移动端默认折叠、双帧 `rAF` + `LocationSearch` 分片就绪前不提前拆掉骨架、1200ms 超时兜底不卡死、展开中途收起取消旧代次与帧回调、`.is-expanding` / `@pointerdown.passive` / `v-if="isSelectDropdownOpen"` / 移动端三段高度与 `.async-skeleton` 单行白底兜底契约）；`frontend/tests/auth/presenceActivity.test.ts`（前端交互与非侵入 URL 追踪、`backend_idle` 活跃自动确认、`frontend_idle` 主动触发/立即关闭及触发失败重试）。

2026-12-24 全栈深度体检回归：`frontend/tests/audit/fullstackAudit20261224.test.ts`（`dataDispatcher` 预解析 GeoJSON 后缀豁免、`useMarkdownRenderer` 代码块防误伤/XSS 转义/`docker→dockerfile` 别名、WMS 1.3.0 EPSG:4326 I/J 像素轴序、`computeJenksBreaks` 半开区间内断点、`useMessage` `strictDuration` 与 `clearAll` 结算 `onClose`、`adminTableFormat.highlightText` Unicode 展开映射、OL WMTS/XYZ 原点与 4326 分辨率、`styleGroup` 容灾校验与 `multiWorld` 经度归一化、Cesium `isViewerAlive` / `{a-d}` 模板归一化 / `rasterHeightMesh` 翻转与 1px 守卫 / `DecodeWorkerPool` 销毁 reject 与禁重建）。

2026-12-29 URL `ut` 参数全生命周期修复回归：`frontend/tests/auth/urlUtLifecycle.test.ts`（`buildUserTypeTag` 全分支与空对象返回空串、`syncUserRoleToUrl` 仅 `/home` 写入/幂等/覆盖伪造 `ut=admin`/清洗占位符、`injectPositionCodeToPath` 剥离旧 `ut` 并按会话补写、`guestTokenStore` 跨标签游客快照随 token 轮换/清除同步失效、`ensureGuestSession` 复用免重发并纠偏 `ut`、`useAuthStore.ensureValidSession` 校验后纠偏）；`frontend/tests/url-state/shareModeQueryNav.test.ts` 新增未登录/分享失败剥离旧 `ut` 及已登录 `/register` 重定向携带 `ut` 用例。
