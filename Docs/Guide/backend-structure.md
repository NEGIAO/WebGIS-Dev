# 后端文件结构

> 📌 本文件是后端 `backend/` 的**唯一权威目录树**（Single Source of Truth）。
> 返回 [项目结构总览](project-structure.md) · [根 README](../../README.md) · [后端 README](../../backend/README.md)
>
> ⚠️ **维护规则**：任何后端文件的增删改都必须同步更新本文件，保持树与实际代码一致。
> 自动门禁：`python Scripts/CheckDocumentation.py` 仅解析下方 fenced `backend/` 树条目，按相对路径双向检查源码/配置文件；排除 `data/`、虚拟环境与缓存，不将正文/注释引用视为条目。

---

```text
backend/
├── app.py  # FastAPI 主入口
├── pyproject.toml  # Python 项目依赖
├── README.md  # 本文件
├── uv.lock  # uv 依赖锁定文件
├── api/                                           # API 路由模块
│   ├── __init__.py                                # 路由注册入口
│   ├── admin.py                                   # 管理员相关接口
│   ├── admin_overview.py                          # 管理员概览单查询与代际感知短 TTL 缓存
│   ├── amap_direction.py                          # 高德路径规划代理（驾车/公交/步行/骑行，与 external_proxy 在 app 层并列挂载单前缀；strategy 0..20 多方案族、cartype/ferry/nightflag、waypoints、avoidpolygons（含81km²面积预检）、限行 province/number、公交 date/time 透传、公交 city 补齐、骑行 v4 信封归一化）
│   ├── api_keys_management.py                     # API 主/备密钥管理 + L2 Agent/高德 Key 池 + 运行时地图 token 池下发
│   ├── api_management.py                          # API 使用管理接口
│   ├── crs.py                                     # 本地离线 CRS 解析与 GeoTIFF 重投影接口（/api/geo/crs/resolve、/api/geo/raster/reproject）
│   ├── external_proxy.py                          # 外部 JSON API 代理（高德/Nominatim/EPSG/IP，EPSG 优先本地 pyproj 离线解析；include 高德路径规划子路由）· V3.6.6 自 V3.6.5 删除后恢复挂载
│   ├── location.py                                # 定位相关接口
│   ├── monitor.py                                 # 日志监控接口
│   ├── statistics/                                # 访问统计包（原 statistics.py 拆分为 9 个子模块，对外门面保持原导出）
│   │   ├── __init__.py                            # 门面 re-export 与 router 注册
│   │   ├── center.py                              # center 聚合与用户/访客统计
│   │   ├── codec.py                               # 统计数据编解码与归档辅助
│   │   ├── endpoints.py                           # 公开统计接口
│   │   ├── endpoints_admin.py                     # 管理员统计接口
│   │   ├── models.py                              # Pydantic 模型与数据结构
│   │   ├── online_mirror.py                       # 在线镜像 session 子集同步
│   │   ├── realtime.py                            # 实时统计快照合并
│   │   └── visits.py                              # 访问事件写入与查询
│   ├── realtime_stats/                            # 实时在线统计 SSE 包（原 realtime_stats.py 拆分为 7 个子模块）
│   │   ├── __init__.py                            # 门面 re-export 与 router 注册
│   │   ├── broadcaster.py                         # SSE 广播循环与即时刷新
│   │   ├── constants.py                           # 超时/心跳/节流常量
│   │   ├── endpoints.py                           # SSE、ping、beacon 与 admin debug 端点
│   │   ├── tickets.py                             # SSE 连接票据签发与校验
│   │   ├── tracker.py                             # 在线连接与同浏览器去重追踪器
│   │   └── tracker_challenges.py                  # 空闲僵尸验证挑战混入
│   ├── historical_imagery.py                      # 历史影像公开目录与元数据探测接口（ESRI Wayback 目录缓存 + tile-info/changes/viewport-changes 公开元数据接口；不中转瓦片/不自建 WMTS）
│   ├── webhook.py                                 # Hugging Face Hub Webhook 接收 + Space 失败邮件告警
│   ├── agent_chat/                                # AI 对话代理（模块化拆分）
│   │   ├── __init__.py                            # 门面 re-export
│   │   ├── constants.py                           # 常量、环境变量
│   │   ├── db.py                                  # DB schema、config CRUD
│   │   ├── routes.py                              # 路由门面与 register_*_routes 注册
│   │   ├── routes_chat.py                         # 对话与流式代理端点
│   │   ├── routes_config.py                       # 用户/管理配置端点
│   │   ├── routes_helpers.py                      # 鉴权、配额与共享辅助
│   │   ├── routes_models.py                       # 模型列表端点
│   │   ├── schemas.py                             # Pydantic 模型
│   │   ├── upstream.py                            # 上游 LLM 调用门面
│   │   ├── upstream_http.py                       # 共享 HTTP 连接池与端点探测缓存
│   │   ├── upstream_parse.py                      # 上游响应与工具调用解析
│   │   ├── upstream_prompt.py                     # 提示词与地图/位置上下文拼装
│   │   ├── upstream_stream.py                     # SSE 流式读取与降级处理
│   │   └── utils.py                               # 纯工具函数
│   ├── auth/                                      # 鉴权模块（模块化拆分）
│   │   ├── __init__.py                            # 门面 re-export
│   │   ├── constants.py                           # 常量、角色、邮箱/昵称/密码校验常量
│   │   ├── db.py                                  # 保守连接配置、只读损坏检测与自动恢复编排
│   │   ├── dependencies.py                        # FastAPI 依赖注入 + EMAIL_BINDING_REQUIRED 拦截 + 计费前置预检；admin 管理端点免扣（V3.7.27）
│   │   ├── email_avatar.py                        # 邮箱头像自动解析（QQ 直链 + GitHub/Gravatar 识别 + Gravatar SHA-256 短超时有界 TTL 缓存探测）
│   │   ├── email_service.py                       # 阿里云邮件推送 SMTP 代理转发服务
│   │   ├── models.py                              # Pydantic 请求模型（邮箱账号/绑定/昵称）
│   │   ├── oauth.py                               # Google/GitHub/Hugging Face OAuth 登录、自动注册与账号绑定服务（授权码 + Google OneTap 双通道）
│   │   ├── oauth_providers.py                     # OAuth 上游 HTTP 客户端连接池、换码与资料归一化
│   │   ├── guest_token.py                         # 游客身份签名 token（HMAC 签发/验签/限频器，V3.7.6）
│   │   ├── password.py                            # 密码哈希/验证
│   │   ├── preferences.py                         # 用户偏好
│   │   ├── quota.py                               # 配额追踪、只读预检、402 额度耗尽 detail 构造（V3.7.27）
│   │   ├── routes.py                              # 认证路由门面与 register_*_routes 注册
│   │   ├── routes_account.py                      # 账号信息、密码与偏好接口
│   │   ├── routes_helpers.py                      # 认证路由共享辅助与冷却检查
│   │   ├── routes_oauth.py                        # Google/GitHub/HF OAuth 路由
│   │   ├── routes_session.py                      # 会话登录/刷新/退出/游客签发路由
│   │   ├── routes_verification.py                 # 验证码发送与校验路由
│   │   ├── schema.py                              # DDL、邮箱账号迁移与数据库维护事件同步
│   │   ├── session.py                             # 会话管理、邮箱与受限绑定 session
│   │   ├── session_archive.py                     # 过期/被取代/被撤销会话归档到 expired_sessions + 30min 清理任务（V3.7.12）
│   │   ├── system_config.py                       # 系统配置
│   │   ├── throttle.py                            # 登录失败节流（进程内滑动窗口，账号维度优先）
│   │   ├── turnstile.py                           # 可配置人机校验（固定官方端点/action/hostname/异常策略）
│   │   ├── user.py                                # 用户 CRUD + 游客名由 guest_uid 派生（防撞名）
│   │   └── verification.py                        # 验证码生成/存储/校验/频率限制
│   └── spatial/                                   # 空间分析 API（模块化拆分，统一 EPSG:3857）
│       ├── __init__.py                            # 门面 re-export router
│       ├── models.py                              # Pydantic 请求/响应模型
│       ├── router.py                              # 路由 + 端点分发 + CRS 统一转换
│       ├── utils.py                               # 坐标重投影（pyproj）+ 几何格式转换 + MAX_GRID_CELLS 常量
│       └── operations/                            # 分析操作实现（纯 EPSG:3857）
│           ├── __init__.py                        # re-export 所有 do_* 函数
│           ├── aggregation.py                     # 空间聚合（网格化/蜂窝化）
│           ├── buffer.py                          # 缓冲区分析
│           ├── convex_hull.py                     # 凸包分析
│           ├── fishnet.py                         # 渔网分析
│           ├── multi_ring_buffer.py               # 多环缓冲区
│           ├── overlay.py                         # 叠加分析（交集/并集/差集）
│           ├── simplify.py                        # 几何简化
│           └── voronoi.py                         # 泰森多边形
│
├── config/                                        # 三层配置统一入口（L1 env / L2 Admin+DB / L3 Secrets）
│   ├── __init__.py                                # 门面 re-export（get_settings/get_str 等）+ 启动时加载根/backend .env
│   ├── catalog.py                                 # 配置全集登记表（key/层级/默认值/是否绝密）
│   ├── load.py                                    # L1/L3 加载 + BackendSettings 快照（AGENT/AMAP env 仅旧部署兜底）
│   ├── public.py                                  # 前端可见公开配置构建
│   └── runtime.py                                 # L2 运行时覆盖（Admin 面板 + system_config，绝密项禁止 DB 覆盖）
│
├── domains/                                       # 领域模块
│   ├── __init__.py                                # 领域包初始化
│   └── tiles/                                     # 瓦片下载域（仅下载管线，非代理；V3.7.28 从 tiles-full 分支恢复）
│       ├── __init__.py                            # 包出口与布局说明（不导出路由，避免宿主误挂代理栈）
│       ├── infra/                                 # 出站头 + SSRF 护栏 shim（转接 core/net_guard）
│       │   ├── __init__.py
│       │   ├── http_headers.py                    # 浏览器兼容出站头 + 防盗链 Referer 白名单
│       │   └── net_guard.py                       # SSRF 护栏 shim（转接 core.net_guard 单点）
│       ├── download/                              # 底图下载（httpx 直连瓦片 + rasterio 合成 GeoTIFF）
│       │   ├── __init__.py
│       │   ├── download.py                        # /api/download/* 路由：双模式任务、配额预扣/退还、进度/取消
│       │   ├── download_helpers.py                # 下载纯校验/坐标转换/估算/TTL/文件名辅助函数
│       │   ├── download_task.py                   # SQLite 任务表（SQLModel）+ TTL 迁移
│       │   ├── tile_engine.py                     # 瓦片拉取/合并核心算法
│       │   ├── tile_postprocess.py                # GeoTIFF 精确裁剪与目标分辨率重采样
│       │   └── task_scheduler.py                  # APScheduler 过期任务清理调度器
│       └── georef/                                # 坐标回注与影像矢量化（四阶段：ZIP 导出 → AI 编辑/生图 API → GeoTIFF 暂存/3D Tiles → 可选矢量化；均不扣配额）
│           ├── __init__.py                        # 子域出口
│           ├── ai_generate_config.py              # 平台级生图 API L2 运行时配置（system_config 存取与脱敏公开投影）
│           ├── ai_generate_engine.py              # 通用 AI 生图 API 引擎（SSRF 护栏、多协议适配、通用响应提取、安全下载与预览）
│           ├── ai_generate_router.py              # /api/georef/{ai-config,ai-generate,staged/{id}/source-image} 与 /api/admin/georef/ai-config 路由
│           ├── grid_engine.py                     # 大范围标准图幅切分（1×1..4×4 / 内边对称重叠）、规划导出与标准 ZIP 打包引擎
│           ├── grid_mosaic.py                     # 大范围分幅上传智能匹配（防 zip-slip）与双策略无缝融合拼接引擎（center_crop / feather+Jacobi）
│           ├── grid_router.py                     # /api/georef/{export-grid,from-geotiff-grid,restore-grid} 第三方批处理 ZIP 导出与融合合并路由
│           ├── pipeline_checkpoint.py             # 流水线 40 分钟断点续跑磁盘检查点（按用户隔离 / 原子落盘 / TTL 2400s / 384MB 上限 / 支持分幅单幅检查点 / 零凭证存储）
│           ├── pipeline_engine.py                 # 一键全流程异步调度引擎（准备影像→AI生图→回注GeoTIFF→可选矢量化，支持断点续跑跳过已完成阶段、零凭证留存与非致命降级）
│           ├── pipeline_grid_runner.py            # 大范围分幅并行流水线 Stages 1–3 执行器（GEOREF_TILE_CONCURRENCY 并发 / 退避重试 / 单幅落盘 / 自动退费与仅补跑失败幅）
│           ├── pipeline_router.py                 # /api/georef/pipeline/{start,{job_id},{job_id}/resume,{job_id}/cancel} 与 /api/georef/staged/{raster_id}/vector 路由
│           ├── router.py                          # /api/georef/{estimate,export,from-geotiff,restore,staged/{id}/download,restore-3d,baimo-tiles,vectorize/inspect,vectorize} 路由与上传校验
│           ├── georef_engine.py                   # 自动选 z / PNG+tEXt 导出 / 现算分辨率回注与四角自检
│           ├── upstream_errors.py                 # 导出瓦片探测坐标抽样与上游错误结构化分类（天地图受限/封禁/超时/无影像）
│           ├── geotiff_import.py                  # 自有 GeoTIFF 提取 .georef.json（零像素快路径）与导出内嵌坐标 PNG（含非正北自动转正北）
│           ├── raster_cache.py                    # 步骤 3 重建 GeoTIFF 用户隔离磁盘暂存缓存（TTL 40min / 容量上限 / touch 续期 / raster_id 零上传复用）
│           ├── vectorize_engine.py                # 影像矢量化引擎（alpha / color_classes / rgb_direct 指定 RGB 直提 / parcel_instances 纯色闭合地块实例，输出 simplestyle 与顶层 id）
│           ├── vectorize_geometry.py              # 影像矢量化纯几何、形态学清洗与 CRS 往返/RFC 7946 环序共享工具
│           ├── vectorize_seamless.py              # 无缝全图分类分区矢量化（像素空间碎斑吞并 + 共享拓扑弧单次简化回退，零缝隙零重叠）
│           ├── model3d_engine.py                  # 局部 GLB → ENU/ECEF root.transform → 3D Tiles 1.1 ZIP（region 取变换后 8 角点包络，节点遍历防环与负索引拒绝；蒙皮/morph/实例显式拒绝；畸形容器/TRS/accessor 字段统一 ValueError→400、无效 CRS 归一 400 干净文案，V3.7.38）
│           ├── baimo_tiles_engine.py              # 大体量 GeoJSON 建筑群四叉树 → ENU/glTF Y-up `.glb` → 3D Tiles 1.1 ZIP 切片引擎（shapely CDT 屋顶三角化 + 孔洞硬边立面）
│           ├── metadata.py                        # .georef.json v1 契约（Pydantic 解析/校验）
│           └── throttle.py                        # export/restore*/vectorize 按配额主体的进程内滑动窗口限流（不扣配额）
│
├── data/                                          # 运行时数据目录
│   └── webgis_auth.db                             # SQLite 认证库（HF 网络挂载默认 DELETE journal）
│
├── services/                                      # 共享业务服务
│   ├── __init__.py
│   ├── historical_imagery.py                      # ESRI Wayback 元数据同步与持久化（优先 waybackconfig.json 含 metadata_layer_url + 旧 Selection 回退 + 幂等列迁移 + 每日/启动调度）
│   ├── wayback_helpers.py                         # ESRI Wayback 纯函数辅助（HTTPS 白名单校验、Web Mercator 数学、元数据解析、跳链与 2D 块切分）
│   ├── wayback_probe.py                           # ESRI Wayback 公开元数据探测服务（Single-Flight、TTL/负缓存、tilemap 并行分段跳链、2D 块覆盖率与真实拍摄日期查询）
│   ├── ip_geo.py                                  # IP 地理定位统一服务（四级降级 + TTL 缓存）
│   └── request_geo.py                             # 统一 IP 地理中枢（请求级缓存 + 私网跳过，一处解析多处复用）
│
├── scripts/                                       # 运维/辅助脚本
│   ├── fetch_wayback_layers.py                    # ESRI Wayback 目录拉取 CLI（--json/--code/--urls/--pure-urls；TILE_SCHEME='zyx' 标注 {z}/{y}/{x} 行/列顺序 + 官方 WMTS Capabilities URL 常量）
│   ├── fetch_wayback_layers.js                    # 同上（Node.js 版，--json 同步输出 tile_url_template/tile_scheme/wmts_capabilities_url）
│   └── check_app_import.py                        # 全量 import app 门禁 + 路由断言（禁止 /proxy|/tiles 中转）
│
├── tests/                                         # 单元测试（按域分组；子目录无 __init__，各文件自插 backend 到 sys.path）
│   ├── test_admin_quota.py                         # 管理员调用计费、账户归一与配额上限回归
│   ├── test_amap_direction_proxy.py                # 高德路径规划代理回归（坐标校验 400、strategy 0..20 与 cartype/ferry/nightflag 边界 422、单前缀挂载、公交 city/cityd 补齐与 502、骑行 v4 信封）
│   ├── test_turnstile.py                          # 人机校验模式、策略、路由接线与公开配置保密回归
│   ├── test_send_code_throttle.py                 # 发码独立IP窗口、并发、过期、信任头与邮箱限频回归
│   ├── test_cors_middleware.py                     # 跨域业务响应头暴露与 CORS 配置回归
│   ├── test_download_quota_estimate.py             # 下载估算前 CRS 归一化与配额瓦片数回归
│   ├── test_georef_ai_generate.py                 # 通用 AI 生图 API 协议识别、响应提取、SSRF 拦截、通道隔离、暂存原图与管理员鉴权回归
│   ├── test_georef_aspect_ratio.py                # 坐标往返画幅比例裁剪与估算契约回归
│   ├── test_georef_grid.py                        # 大范围分幅规划、feather/center_crop 拼缝质量、4×4 ZIP 往返与并行退费续跑回归
│   ├── test_georef_pipeline.py                    # 一键后台异步流水线（底图/GeoTIFF 全链路、配额预检零扣费、SSRF、取消、跨用户 404 与零要素降级）
│   ├── test_georef_throttle.py                     # 坐标往返滑动窗口限流、重试和身份隔离
│   ├── test_georef_restore_endpoints.py            # restore 暂存/按需下载/跨用户隔离/raster_id 复用矢量化与 restore-3d HTTP 契约（含已移除 restore-vector 断言）
│   ├── test_georef_restore_model3d.py              # 最小 GLB 夹具、metric_enu/canvas_fit、cos(lat)、ECEF 正交与 3D Tiles 结构、畸形容器/TRS 与无效 CRS 均 ValueError（V3.7.38）
│   ├── test_baimo_tiles_engine.py                  # GeoJSON 建筑四叉树切片、凹多边形孔洞 CDT、glTF Y-up 朝向与对齐校验、3D Tiles 1.1 与 /api/georef/baimo-tiles 契约
│   ├── test_location_inconsistency_fix.py          # 定位中枢复用、访问事件与服务端时间戳契约
│   ├── test_oauth_avatar_url.py                    # OAuth 头像 URL 归一化与来源安全回归
│   ├── test_email_avatar.py                        # 邮箱头像自动解析（QQ/OAuth/Gravatar/预设统一优先级、TTL 缓存、二级兜底、三态契约）回归
│   ├── test_request_geo.py                         # IP 中枢私网跳过、请求缓存与异常降级
│   ├── test_session_expiry.py                      # 会话过期硬上限、撤销与归档边界
│   ├── test_agent_map_context.py                  # AgentMapContextV1 Schema 与 prompt 格式测试
│   ├── test_agent_stream.py                       # Agent 流式单测（delta 提取/工具调用拼装/SSE 帧/IP 定位缓存，V3.7.7；流式模式三态归一、非 SSE 同轮降级与零产出诊断、思考字段 SSOT、extra_body 原样透传，V3.7.25；零输出干净 [DONE] 轮换下一候选回归，2026-12-18）
│   ├── test_agent_performance.py                  # Agent 性能优化回归（共享 HTTP 连接池/重定向禁用/端点探测缓存/meta 首帧契约/system_config 缓存失效/模型缓存与 refresh 绕过/Schema 放宽，2026-12-23）
│   ├── test_api_usage_subject.py                  # 管理面「今日用量」按配额主体查询（游客 guest_uid 映射/正式用户直查/未知用户降级，V3.7.26）
│   ├── test_api_info_route_expansion.py           # /api/info 路由展开（FastAPI 0.165 延迟 include_router 占位展开、核心路由可达，V3.7.26）
│   ├── test_config_env_loading.py                 # 配置与环境变量加载测试
│   ├── test_conn_reuse.py                         # 线程本地连接复用（复用/代际丢弃/线程隔离/损坏恢复/自愈，V3.7.7-8）
│   ├── test_db_transient_corruption.py            # 执行期瞬态损坏自愈（分类器/只读退避重试/写透传/耗尽抛出，V3.7.9；多线程共享连接并发校验补强，V3.7.30）
│   ├── test_email_service_tls.py                  # SMTP 传输加密单测（465 隐式 SSL / 25·80·587 强制 STARTTLS / 降级 fail-closed，V3.7.30）
│   ├── test_georef_restore_alpha.py               # 坐标回注透明背景回归（4 波段 RGBA + ALPHA=YES/不透明仍 3 波段/半透明不二值化/透明像素 RGB 不被改写/路由响应头契约，V3.7.29）
│   ├── test_georef_restore_truncated.py           # 坐标回注上传图被截断回归（缺 IEND 无损补齐 / 无 IDAT 与半截像素流拒绝 / RGB-RGBA 像素守恒，V3.7.32）
│   ├── test_georef_zoom_fallback.py               # 坐标往返导出高缩放层级空瓦片/占位图自动探测回退单测（V3.7.30）
│   ├── test_guest_identity.py                     # 游客身份治理（token 签发/验签/限频/派生桶/保留期清理，V3.7.6；sessions 行写入失败返回 False 不签发 token，2026-12-18）
│   ├── test_audit_security_and_reliability.py     # 深度体检安全/并发/可靠性回归测试（2026-12-24）
│   ├── test_auth_boundaries.py                    # W5-A 鉴权与在线镜像 P2 边界回归（require_admin 403/游客伪造拒签/吊销 session_sig 心跳 401）
│   ├── test_backend_perf_optimizations.py         # W2-A 后端性能优化回归（tracker 二级索引/单事务写入/公告缓存/异步 GDAL 关闭）
│   ├── test_crs_edge_cases.py                     # W5-A 后端 CRS/Web Mercator 瓦片数学边界回归
│   ├── test_download_boundaries.py                # W5-A 下载服务 SSRF/账号隔离/取消清理边界回归
│   ├── test_henu_arcgis_token.py                  # henu_arcgis_token L2 运行时地图 Token 池注册与下发测试（2026-12-24）
│   ├── test_historical_imagery.py                 # 历史影像 _normalize_entries 排序/去重/XYZ URL 生成 + build_wayback_catalog 字段语义（tile_scheme/官方 WMTS URL/错误脱敏）回归
│   ├── test_net_guard.py                          # 出站护栏：回环 host 判定 / 私网与 CGNAT IP 判定 / DNS 解析复判与 fail-closed 缓存（2026-12-18）
│   ├── test_secret_masking.py                     # 管理面敏感值掩码（列判定/行掩码/掩码回写拦截，V3.7.6）
│   ├── test_webhook_helpers.py                    # HF Webhook 密钥头 / Space id 信任边界 / stage 提取单元测试（含非 ASCII secret 错配返回 401 而非 500，2026-12-18）
│   ├── test_realtime_stats.py                     # 实时在线追踪回归（多标签隔离/同浏览器去重/注销清理/TTL/beacon/is_disconnected await 21 例）
│   ├── test_online_presence.py                    # 在线统计加固回归（写出证据接线/名单隐私/ping 节流/设备 ID 落库/4h 硬闸/角色身份去重，V3.7.28）
│   ├── test_sqlite_recovery.py                    # SQL 清理、维护事件、恢复成功/失败与激活回滚测试
│   ├── test_quota_status_and_boundaries.py        # 402 状态码 / 预检只读 / admin 免扣 / 扣费边界依赖核对（V3.7.27）
│   ├── test_statistics_supabase.py                # Supabase 访客同步 payload 测试（event_id 映射/默认值/经纬度透传/quota_subject 回退，V3.7.18）
│   ├── test_agent_config_zero_values.py           # Agent 配置 temperature/top_p 显式 0.0 不被折叠为默认值（GET/POST user-config + provider 回退，2026-12-18）
│   ├── test_http_exception_headers.py             # HTTPException 统一处理器透传 Retry-After 等响应头（2026-12-18）
│   ├── test_login_legacy_throttle.py              # 旧版 username 登录分支接入失败计数与成功清零节流（2026-12-18）
│   ├── test_download_cancel_refund.py             # 下载任务在 worker 启动前取消时退还预扣配额（2026-12-18）
│   ├── test_download_non200_error.py              # 下载非 200 状态码识别、快速熔断、日志脱敏与全额退还配额（2026-12-20）
│   ├── test_spatial_auth.py                       # 空间分析接口要求登录/游客身份（不消耗配额，2026-12-18）
│   ├── test_ssrf_outbound_guards.py               # agent override_base_url 与底图下载模板的 DNS SSRF 复判/fail-closed（2026-12-18）
│   ├── test_guest_l2_config.py                    # 游客 TTL/签发限频/保留期改走 L2 get_effective_int 且每轮重读（2026-12-18）
│   ├── test_oauth_bind_ticket.py                  # OAuth 绑定 ticket 携带 state 用户名并与当前 session 校验（2026-12-18）
│   ├── test_agent_proxy_ssrf.py                   # 个人 Key 代理端点 SSRF 护栏与 Agent 调用日志端点归因（2026-12-18）
│   ├── test_storage_generation_and_async_guards.py # historical_imagery 代际守卫 / 实时统计线程化 / api_management 单一定义（2026-12-18）
│   ├── test_session_invalid_structured_401.py    # 会话失效 401 结构化 SESSION_EXPIRED：auth/routes 六处纯字符串 detail 修复 + 静态回归（2026-12-18）
│   ├── test_crs_service.py                        # 本地离线 pyproj CRS 解析与 rasterio GeoTIFF 重投影单元测试（2026-12-19）
│   ├── test_crs_endpoints.py                      # /api/geo 路由级测试：VRT/WMS 上传 400 拒绝、损坏文件 400、413 体积上限与中间件、响应头截断（2026-12-19）
│   ├── test_spatial_performance_parity.py         # fast-anything 性能优化等价回归：重投影/聚合/渔网/CRS 缓存拷贝隔离（2026-12-21）
│   ├── test_fullstack_audit_20261224.py           # 2026-12-24 全栈深度体检回归：GLB DAG 守卫、RFC 7946 环序、平顶 Hexbin/凸包、CRS 波段上限、monitor Request、CGNAT/IPv6 zone、验证码上限与非 ASCII、登录限流桶回收、Agent SSE 异常块、瓦片上限
│   ├── test_r2_backend_perf_and_concurrency.py    # R2-W2 后端性能、缓存失效、并发 SQLite 与下载异步卸载回归
│   ├── test_tile_postprocess.py                   # R2-W3 GeoTIFF 裁剪与重采样行为测试
│   ├── test_download_helpers.py                   # R2-W3 下载辅助函数行为测试
│   ├── test_oauth_providers.py                    # R2-W3 OAuth 提供商归一化与 ID Token 校验测试
│   ├── test_tile_engine_ssrf.py                   # 瓦片下载 SSRF 纵深防御回归（协议/私网/元数据/DNS rebinding/重定向/体积上限，V3.7.52）
│   ├── test_log_sanitizer.py                      # 日志格式化层 CR/LF 与行分隔符防注入回归（V3.7.52）
│   ├── test_georef_pillow_hardening.py            # Pillow 解码白名单、Image.MAX_IMAGE_PIXELS 锁定、畸形 TIFF/损坏图片 400 与瓦片探测尺寸门禁回归（V3.7.54）
│   ├── test_georef_from_geotiff.py                # 自有 GeoTIFF 提取 .georef.json 与 PNG 导出回归（UTM 零像素/16 位 RGBA 与 NoData/CGCS2000 42 带/旋转校正/非法 400）
│   ├── test_georef_vectorize.py                   # 影像矢量化引擎与 HTTP 契约回归：GeoTIFF 直入、PNG+sidecar/内嵌 tEXt、高德浅色底图防吞没、Alpha 提取、多色合并、内环空洞与 RFC 7946 环序、CORS 响应头、400/413/VRT/500 安全边界（2026-12-25）
│   ├── test_phase5_backend_perf.py                # Phase 5 后端性能回归：ETag/304/Cache-Control/CORS max-age、空在线零写库、token_sig 索引回填、OAuth 单查、ip_geo 总预算、/models 404 与 default_ai 跳 runtime、log_visit 单 fsync、stdlib sqlite3 download_task、Wayback 12h 跳过、纯 ASGI 中间件 413 CORS 与瓦片任务内 DNS 复用（2026-12-29）
│
└── core/                                          # 横切基础能力
    ├── __init__.py                                # 包初始化
    ├── log_sanitizer.py                           # 日志格式化层 CR/LF 与行分隔符防注入清洗器（V3.7.52）
    ├── secret_masking.py                          # 敏感值掩码（列名判定/掩码器/掩码回写拦截，V3.7.6）
    ├── coord_transform.py                         # GCJ-02/WGS84 坐标纯数学（无 IO；供 location 展示）
    ├── crs_service.py                             # 本地离线 pyproj CRS 解析与 rasterio GeoTIFF 重投影引擎
    ├── net_guard.py                               # SSRF 主机判定与实时防重绑定传输层（agent override_base_url / 底图下载模板 / tile_engine / georef_engine；V3.7.52）
    ├── sqlite_maintenance.py                      # database_maintenance_events 表与恢复 JSON manifest 同步
    ├── sqlite_recovery/                           # SQLite 损坏备份与自动恢复包（原 sqlite_recovery.py 拆分为 7 个子模块）
    │   ├── __init__.py                            # 门面 re-export
    │   ├── activation.py                          # staging 激活、回滚与空库降级
    │   ├── bundle_io.py                           # 源库文件束拷贝与时间戳备份
    │   ├── models.py                              # 恢复结果与上下文模型
    │   ├── orchestrator.py                        # 完整恢复流程编排
    │   ├── sql_ops.py                             # SQL 导出与重建操作
    │   └── validation.py                          # 数据库完整性校验
    └── time_utils.py                              # 北京时间工具 + 整点报时后台任务
```

> **`backend/domains/tiles/` 仅含本地计算子域**：`download/`（V3.7.28 恢复的瓦片直连下载）与 `georef/`（V3.7.28 新增的坐标往返：PNG 导出与 GeoTIFF 回注，不扣配额），**不含纠偏/直通代理**（`/proxy/*`、`/tiles/*` 仍未在仓库，属平台红线禁项）。瓦片纠偏/代理的开源实现见独立仓 `tile-proxy`，前端地图显示仍走 `https://vpn.negiao.cn/proxy/*`。业务说明见 [`Docs/Architecture/tile-rectify-system.md`](../Architecture/tile-rectify-system.md)。`download_router` 与 `georef_router` 由 `app.py` **无条件挂载**（本地与 HF 同一份入口），故 HF 上这两组路由可达；是否开放属部署方平台政策决策。

