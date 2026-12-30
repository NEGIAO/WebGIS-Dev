# 项目结构详解

> 📌 本文件维护**项目根级目录总览**与 **Docs 文档树**。前后端详细文件树已拆分为独立文件（原子化维护，避免重复）：
>
> - 📂 前端完整文件树 → [`frontend-structure.md`](frontend-structure.md)
> - 📂 后端完整文件树 → [`backend-structure.md`](backend-structure.md)
>
> 返回 [根 README](../../README.md)
>
> ⚠️ **维护规则**：根级目录或 Docs 结构变动时更新本文件；前后端内部文件增删改请更新对应的 structure 文件。

---

## 目录治理约定（V3.6.37 起）

本仓库文档按**生命周期**分区，而非按「都是 md 就放一起」：

| 目录 | 只放什么 | 不放什么 |
|---|---|---|
| `Docs/Architecture/` | **现行有效**的架构说明（读者据以理解系统现在的样子） | 历史重构过程、未实施方案 |
| `Docs/Architecture/decisions/` | **日期命名**的历史重构记录（「当时怎么改的」） | 现行架构 |
| `Docs/Guide/` | **稳定**的操作指南、约定、清单 | 方案（plan）、待办 |
| `Docs/TODO/` | 方案与待办（入口见 [`TODO/README.md`](../TODO/README.md)） | 已完成项（迁 `archive/`）、参考规范（迁 `Architecture/`） |
| `Docs/TODO/archive/` | 已实施或已废弃的方案（**只迁移不删除**） | 活跃方案 |
| `Docs/LLM_record/` | 逐次开发日志（不可改写，见 Force_command §6） | 方案、架构 |
| `Docs/Demo/` | 演示页与样例数据（**非文档**，见其 README） | 任何说明类文档 |

---

## 根级目录总览

```text
WebGIS_Dev/
├── .github/
│   ├── codeql/codeql-config.yml       # CodeQL 默认高精安全套件与 paths-ignore 排除配置
│   └── workflows/                     # CI/CD（PR Check + 前端多渠道静态部署 + 全栈 HF Space 单容器部署 + CodeQL + 包体积基线 CI 实测更新）
│
├── frontend/                          # 前端工程（Vue 3 + Vite + OpenLayers + Cesium）
│   └── src/                           # 详细文件树见 frontend-structure.md
│
├── backend/                           # 后端工程（FastAPI，随全栈镜像部署于 HF Spaces）
│   ├── api/                           # API 路由模块，详细文件树见 backend-structure.md
│   └── config/                        # 三层配置统一 loader（L1 env / L2 Admin+DB / L3 Secrets）
│
├── deploy/                            # 部署编排与环境文件统一收敛处
│   ├── Dockerfile                     # 全栈单镜像构建（nginx 前端静态 + FastAPI 两服务同容器）
│   ├── Dockerfile.dockerignore        # 全栈镜像构建上下文白名单
│   ├── Dockerfile.hf                  # HF Space 轻量镜像（复用 GitHub Actions 预构建同源 dist）
│   ├── Dockerfile.hf.dockerignore     # HF Space 轻量镜像构建上下文白名单
│   ├── docker-compose.yml             # 本地编排：api + web + app(prod 仿真 profile)
│   ├── nginx.conf                     # 全栈容器 nginx 主配置（静态前端 + /api /tiles /proxy /monitor 透传 + 瓦片短缓存）
│   ├── .env                           # L1 不涉密，tracked，生产基线
│   ├── .env.local                     # L1 不涉密，tracked，本地开发覆盖值
│   └── .env.example                   # 配置全集 registry（L1/L2/L3 权威入口）
│
├── Scripts/                           # 门禁与维护脚本
│   ├── CheckConfigRegistry.py         # 配置登记门禁（裸 getenv / 未登记 key / 散落 VITE_ / 硬编码域名）
│   ├── CheckDomainDeps.py             # 前端领域单向依赖门禁（禁止 common→ol/cesium、ol↔cesium）
│   ├── CheckDocumentation.py          # 文档门禁（后端完整相对路径双向核对 + 顶层 TODO 索引覆盖）
│   ├── CheckStructureTree.py          # 结构树漂移门禁（structure 文件 ⇄ 磁盘双向 diff）
│   ├── CheckUiConventions.py          # UI 约定门禁（硬错误 window.confirm/alert、transition:all + 四项棘轮指标：z-index 魔数 / 原生 select / 内联 svg / 硬编码色值）
│   ├── CheckVueParadigm.py            # Vue 视图/实例分离范式完整性门禁（单 script src / 样式内聚禁外置 src / 零宏 / 零保留前缀 / 零原型公有方法）
│   ├── CheckVersionConsistency.py     # 版本号一致性门禁（README 简介行/版本表首行/页脚 ⇄ CHANGELOG 首条；版本表恒定 3 行）
│   ├── CheckArchGuardrails.py         # 架构防腐化门禁（前后端零环、禁遗留桶/纯通配垫片、Vue 内联脚本上限、超长文件棘轮）
│   ├── CheckBundleBudget.py           # 前端包体积棘轮门禁（入口/路由静态闭包 gzip 硬指标 + entry_js 告警；工具链一致性校验）
│   ├── arch-guardrails-baseline.json  # CheckArchGuardrails 的棘轮基线（--update 收紧）
│   ├── bundle-budget-baseline.json    # CheckBundleBudget 的棘轮基线（历史 CI 实测基线存档）
│   ├── BenchmarkBackend.py            # 开发期后端热点性能基准脚本（tracker/广播/瓦片下载阻塞/SQLite/SSE，不进 HF 运行时）
│   ├── campus_fine_3d.py              # 校园正射影像 LOD2.5 精细三维建模与 GLB 直出（Blender 3.6+/4.x/5.x）
│   ├── geojson_to_3dtiles.py          # 大体量建筑 GeoJSON → 3D Tiles 1.1 ZIP 离线切片 CLI（复用 baimo_tiles_engine）
│   ├── campus_output/                 # 建模脚本运行产物（campus_fine_3d.glb / verify_topdown.png，不入源码门禁）
│   ├── SyncStructureTree.py           # 结构树文档 .js → .ts 批量同步辅助脚本
│   ├── ui-conventions-baseline.json   # CheckUiConventions 的棘轮基线（四项指标当前值，--update 收紧）
│   ├── tests/
│   │   └── test_maintenance_gates.py  # 域依赖与文档门禁的成功/失败 fixture 回归测试
│   └── archive/                       # 已废弃脚本，仅留档不执行
│       └── UpdateReadmeTree.py        # [已废弃 V3.6.37] 生成 FileTree.md（该文件已不存在）
│
├── Docs/                              # 项目文档（详见下方 Docs 文档树）
│   ├── LLM_record/                    # 维护日志（按日期归档）
│   ├── Architecture/                  # 现行架构 + decisions/ 历史记录
│   ├── Guide/                         # 指南、约定、门禁说明
│   ├── Demo/                          # 演示页与样例数据（⚠️ 非文档）
│   ├── TODO/                          # 方案与待办（⚠️ 入口见其 README.md）
│   ├── Example_prompt.md              # 任务启动提示词模板（目标/交付/验收四类模板）
│   ├── Force_command.md               # Agent 执行规范（执行原则/硬边界/验收门禁/红线/机器人 PR）
│   └── README_EN.md                   # 英文版 README
│
├── AGENTS.md                          # 仓库级 Agent 自动加载指令（默认持续执行/自主纠错/验证）
├── LocalDev.bat                       # Windows 一键启动脚本（容器化全栈：web+api 双服务）
├── Write-Color.ps1                    # LocalDev.bat 彩色输出辅助脚本
├── .gitignore
├── LICENSE
└── README.md                          # 项目门户页
```

> **已迁出**：`workers/` —— Cloudflare Worker 源码现居 `NEGIAO.github.io` 仓库 `workers/`，本仓库不再保留副本。

---

## Docs 文档树

```text
Docs/
├── LLM_record/                        # 维护日志（按日期归档，不可改写）
│   ├── 26-04/ ~ 26-06/                # 早期日志（含 06-27 / 06-28 / 06-29 等不规则命名子目录，按 §6 保持原样）
│   ├── 26-07/                         # 2026-07（配置收敛、体积云画质/大气修复、OAuth 云优化、Agent 命令总线重构）
│   ├── 26-08/                         # 2026-08（底图 SSOT 重构、Review 修复、结构树同步）
│   ├── 26-09/                         # 2026-09（瓦片代理 VPS 迁移、在线 presence 身份修复）
│   ├── 26-10/                         # 2026-10（天地图多环裁剪、落地页 NJNU 重构、Cesium 绘制测量+贴地统一化、V3.6.24/3.6.36 归并）
│   ├── 26-11/                         # 2026-11（全量 TS 严格模式、Vue 范式化组件重构、Cesium OSM 容灾、在线用户统计高精度修复）
│   └── 26-12/                         # 2026-12（五级行政区划扩展、暂存区 Code Review 修复、文档体系重构、全站 emoji 图标化、用户中心视觉与弹层修复、天地图 MVT 主题族、HF OAuth 头像修复、GeoJSON 严格合规、骨架屏体系、UI 原语层、工具面板 UI 对齐、天气地图取点与 429 防护、四面板 UI 重构、批次版本归并、Agent 流式模式统一规范、默认 AI 思考链路、思考参数原样透传、API Key 自动回填、管理员配额扣减、TODO 全量核实、遗留收口 / SMTP TLS / CI 门禁 / UI 原语清零 `<select>` / 天地图矢量属性保留、第二批遗留回归 / 子层透明度 / Turnstile / 认证惰性门面；2026-12-12-legacy-todo-followthrough.md；2026-12-13-layer-switcher-ui-redesign.md；2026-12-13-cesium-tool-panel-ui-redesign.md；2026-12-13-backlog-p1-p2-batch-and-bundle-slim.md；2026-12-13-staged-batch-review-and-version-merge.md；2026-12-13-georef-prompt-presets.md；2026-12-13-docs-and-todo-reconciliation.md；2026-12-13-code-and-asset-cleanup.md；2026-12-13-ui-icons-and-tokens-cleanup.md；2026-12-13-l3-architecture-cleanup.md；2026-12-13-basemap-panel-bidirectional-binding.md；2026-12-13-georef-restore-truncated-png.md；2026-12-13-v3732-staged-review-and-consolidation.md；2026-12-13-extent-source-unification.md；2026-12-13-fix-export-extent-layer-command.md；2026-12-13-fix-extent-layer-event-forwarding.md；2026-12-13-fix-extent-picker-toc-wired.md；2026-12-13-v3732-final-review-and-release-consolidation.md；2026-12-17-legacy-issue-cleanup.md；2026-12-18-bug-and-legacy-audit-fixes.md）
│       ├── 2026-12-25/                # 超大模块拆分重构 + V3.7.49/V3.7.50/V3.7.51/V3.7.53 暂存区审查与归并 + 两轮优化台账与日志 + 栅格双模重投影与虚拟金字塔 + 二进制错误体解析修复 + 共享资源文件夹默认折叠 + 安全告警审计与残留清理 + Pillow Dependabot #188 复核加固 + AI 影像矢量化闭环 + 三源矢量瓦片拓扑升级（21 篇）
│       │   ├── 2026-12-25-fix-arraybuffer-blob-error-parsing.md # 修复 arraybuffer/无类型 Blob 响应 JSON 错误体截断并保留结构化 detail
│       │   ├── 2026-12-25-georef-raster-to-vector.md # 影像矢量化全栈闭环（GeoTIFF/PNG+sidecar→RFC 7946 GeoJSON 自动分色回流、5×5 圆盘去鬼影/锁角 Taubin 平滑、真实高德样本调优与架构文档同步）
│       │   ├── 2026-12-25-large-module-modularization-refactor.md # 前后端 6+9 个大模块拆分为包/子模块/composable/子组件并保持既有测试与导出契约
│       │   ├── 2026-12-25-optimization-ledger.md # W1–W5 与 R2-W1–R2-W5 优化批次总台账（状态/数据/提交/门禁，已归并 V3.7.50）
│       │   ├── 2026-12-25-ol-raster-pyramid-and-reproject-resilience.md # OL 栅格虚拟金字塔全幅渲染修复与后端重投影加速/超时兜底
│       │   ├── 2026-12-25-pillow-dependabot-188-audit-and-hardening.md # V3.7.54 Pillow Dependabot #188 可达性复核、解码白名单/像素上限加固与处置留痕
│       │   ├── 2026-12-25-r2-engineering-optimization.md # R2-W1–R2-W5 第二轮深度工程优化日志（性能/并发/拆包/令牌/盲区单测）
│       │   ├── 2026-12-25-raster-reproject-mode-choice.md # 非标准坐标系 GeoTIFF 前后端双模重投影与智能推荐（OL 2D + Cesium 3D）
│       │   ├── 2026-12-25-security-alerts-audit-and-fix.md # V3.7.52 安全告警深度审计与真问题修复（SSRF/日志格式化/前端三项加固）
│       │   ├── 2026-12-25-security-residual-alerts-cleanup.md # V3.7.53 Security 残留 305 条清理（调用点日志清洗/误报注释/CodeQL 降噪）
│       │   ├── 2026-12-25-shared-resource-folders-default-collapsed.md # 共享资源目录树文件夹默认折叠，点击后再展开
│       │   ├── 2026-12-25-v3749-staged-review-and-consolidation.md # V3.7.49 暂存区 Code Review、AdminControlPanel ref 写入缺陷修复与版本统一
│       │   ├── 2026-12-25-v3750-staged-review-and-consolidation.md # V3.7.50 暂存区 Code Review、PanelPort/tracker 4 处边界缺陷修复与版本归并
│       │   ├── 2026-12-25-v3751-staged-review-and-consolidation.md # V3.7.51 暂存区 Code Review、4 组栅格/并发/错误解析缺陷修复与版本归并
│       │   ├── 2026-12-25-v3753-staged-review-and-consolidation.md # V3.7.53 暂存区三路并行 Code Review、安全/矢量化/拓扑修复、Landing 文案同步与版本归并
│       │   ├── 2026-12-25-vector-tile-topology-upgrade.md # 高德/腾讯/天地图矢量瓦片共享平面几何内核与整数格网拓扑升级
│       │   ├── 2026-12-25-w1-frontend-perf.md # W1 前端性能：包体积棘轮门禁、入口按需加载、泄漏与响应式优化
│       │   ├── 2026-12-25-w2-backend-perf.md # W2 后端性能与稳健性：基准脚本与 4 热点路径优化
│       │   ├── 2026-12-25-w3-architecture-guardrails.md # W3 组织架构治理：消环、删遗留桶与防腐化门禁
│       │   ├── 2026-12-25-w4-ux-interaction.md # W4 交互与体验：面板 URL 同步、触控目标、i18n 与主题令牌棘轮
│       │   └── 2026-12-25-w5-quality-closure.md # W5 质量闭环：授权拍板项收口、盲区测试与 TODO 对账
│       ├── 2026-12-24/                # V3.7.46 归并（4 篇）+ V3.7.47 归并（8 篇：高德旧版底图、全栈深度体检、IP/GPS 确认与 TOC、栅格色带、DBF 编码、分类规则重设计、规则列表 UI 修复与暂存区 Code Review）+ V3.7.48 分片加载失败恢复（1 篇）
│       │   ├── 2026-12-24-amap-old-style7-basemap.md # 新增高德旧版 style=7 电子底图（GCJ 直连 / WGS 代理）与推荐收录
│       │   ├── 2026-12-24-chunk-load-recovery.md # V3.7.48 发版后旧分片 404 / 动态导入失败的受保护整页恢复与 CF 404 长缓存根因
│       │   ├── 2026-12-24-cleanup-dead-files.md # 清理 6 个无引用前端死文件并同步结构与架构文档
│       │   ├── 2026-12-24-deep-audit-bugfix-and-perf.md # 前后端深度体检缺陷修复、并发治理、首屏包瘦身与 UI 令牌收口
│       │   ├── 2026-12-24-fullstack-deep-audit-quality-perf-refactor.md # 全栈深度体检：Bug 修复、遗留清理、性能优化与结构治理
│       │   ├── 2026-12-24-henu-arcgis-token-l2.md # custom_China_Blender ArcGIS Token 迁移至 L2 动态密钥池
│       │   ├── 2026-12-24-ip-gps-locate-confirm-toc.md # IP/GPS 自动定位改为 3 秒确认移动视图并自动加入 TOC
│       │   ├── 2026-12-24-raster-color-ramp-grayscale.md # 单波段栅格 14 色带选择、锁眼影像默认黑白与单条件表达式修复
│       │   ├── 2026-12-24-shp-dbf-encoding-fix.md # Shapefile DBF 中文属性乱码（LDID/CP936/GBK 回退）修复
│       │   ├── 2026-12-24-toc-classification-rules-redesign.md # TOC 样式编辑器「分类与规则」重设计与纯函数分类引擎
│       │   ├── 2026-12-24-toc-rule-list-ui-fix.md # TOC 规则列表 flex 压缩溢出与运算符网格错位修复
│       │   ├── 2026-12-24-v3746-staged-review-and-consolidation.md # V3.7.46 暂存区 Code Review、缺陷修复与版本统一
│       │   └── 2026-12-24-v3747-staged-review-and-consolidation.md # V3.7.47 暂存区 Code Review 全量修复与版本统一
│       ├── 2026-12-23/                # V3.7.45 归并（AI 对话/UI）+ V3.7.46 归并（邮箱头像自动解析、OL 大半径圆白屏修复）
│       │   ├── 2026-12-23-agent-chat-fullstack-optimization.md # Agent 后端连接池/缓存/单趟流式与前端多会话抽屉/预算窗口/RAF 合帧优化
│       │   ├── 2026-12-23-agent-stream-readtimeout-fix.md # NVIDIA 模型 ReadTimeout 排查、防整轮重试与 `: connected` 首帧刷新
│       │   ├── 2026-12-23-chat-confirm-and-hero-chips-restore.md # 清空/删除恢复双击 toast 确认与空态 Hero 居中胶囊布局优化
│       │   ├── 2026-12-23-chat-reply-ui-and-autoscroll.md # 对话回复 UI 回合化与确定性粘底滚动优化
│       │   ├── 2026-12-23-email-avatar-auto-resolve.md # 邮箱/OAuth 头像自动解析、Gravatar 缓存探测与统一优先级收口
│       │   ├── 2026-12-23-fix-ol-circle-white-screen.md # 修复 2D OpenLayers 绘制大半径圆白屏与高亮越界
│       │   ├── 2026-12-23-restore-chat-markdown-styles.md # 聊天 Markdown 排版与代码块复制按钮修复
│       │   ├── 2026-12-23-ui-dialog-visual-upgrade.md # UiDialog / UiConfirmHost 语义色调、图标与层级视觉升级
│       │   └── 2026-12-23-v3745-staged-review-and-consolidation.md # V3.7.45 暂存区 Code Review、缺陷修复与版本统一
│       ├── 2026-12-22/                # 落地页 MOTE 3D 星球沙盒入口
│       │   └── 2026-12-22-landing-mote-planet-entry.md # 纯静态 3D 星球沙盒页脚入口接通与 i18n
│       ├── 2026-12-21/                # 全链路性能优化与仓库审计修复
│       │   ├── 2026-12-21-fast-anything-perf-optimization.md # 空间/CRS/航线/属性/裁剪/样式解析热路径优化与 basemapPresets 迁移
│       │   └── 2026-12-21-repo-audit-bugfixes.md # SQLite sqlite_master 探测、Dockerfile --no-dev 与统计口径/测试环境修复
│       ├── 2026-12-20/                # V3.7.44 归并：移动端图层切换器展开骨架修复 + 暂存区 Code Review 与版本统一 + 下载非 200 退额（归入 V3.7.45）
│       │   ├── 2026-12-20-download-non200-error-and-refund.md # 底图下载非 200 识别、快速熔断、脱敏日志与全额退还配额
│       │   ├── 2026-12-20-layer-switcher-mobile-expand-skeleton-fix.md # 骨架生命周期（双帧 + LocationSearch 预加载 + 超时兜底）、过渡态去 blur、移动端高度对齐与单行 fallback 骨架修复日志
│       │   └── 2026-12-20-v3744-staged-review-and-consolidation.md # V3.7.44 暂存区 Code Review、缺陷修复与版本统一
│       ├── 2026-12-19/                # V3.7.43 归并：落地页版本徽章与多坐标系功能卡、多坐标系导入规范化、大文件遮罩确认、属性表 UI 修复、英文 i18n / 游客偏好 403 / 切 3D 贴脸修复、V3.7.42 批次全面评审与补审修复
│       │   ├── 2026-12-19-attribute-table-ui-fixes.md # 属性表 UI/交互修复日志
│       │   ├── 2026-12-19-en-i18n-guest-403-3d-mirror-framing-and-v3742-review.md # 英文 i18n / 游客偏好 403 / 切 3D 贴脸修复与 V3.7.42 批次全面评审
│       │   ├── 2026-12-19-landing-hero-version-and-multi-crs-feature.md # 落地页首屏版本徽章与多坐标系功能卡
│       │   ├── 2026-12-19-large-file-overlay-confirm.md # ≥50 MB / ≥200 MB 大文件导入遮罩确认
│       │   ├── 2026-12-19-multi-crs-import-normalization.md # 多坐标系识别、解析、确认与规范化
│       │   ├── 2026-12-19-presence-dual-idle-verification.md # 僵尸用户前后端双侧协同判定与可关闭验证弹窗（归入 V3.7.44）
│       │   ├── 2026-12-19-v3742-staged-review-and-consolidation.md # V3.7.42 暂存区审查与版本归并
│       │   └── 2026-12-19-v3743-staged-review-and-consolidation.md # V3.7.43 暂存区 Code Review、缺陷修复与版本统一
│       ├── 2026-12-18/                # Bug 与历史遗留问题审计及集中修复：后端配置/配额/节流/鉴权/SSRF + 前端手势锁/Agent draft-then-commit/401 会话/OL-Cesium 生命周期 + 八代理并行审查
│       │   ├── 2026-12-18-bug-and-legacy-audit-fixes.md # 审计修复日志：第一批 13 项 + 第二批 11 项 + 第三批 13 项 + 第四批主题 A–F（401/SSRF/guest/spatial/OL/Cesium）+ 7 项决策台账
│       │   └── 2026-12-18-v3741-staged-review-and-consolidation.md # 并行 V3.7.41 暂存区 Code Review 与版本归并日志（另一任务产出）
│       ├── 2026-12-17/                # 历史遗留问题清理 + Turnstile 注册链路修复与在线僵尸用户检测 + HF 版本号/发码内嵌门禁 + 僵尸验证成功率修复；V3.7.40 归并：本地 Docker AI 宿主网关联调 + 移动端整页缩放锁 + 三维模块加载进度与人物漫游修复 + 地名搜索自动折叠与高德默认/UI 重构 + 暂存区审查归并
│       │   ├── 2026-12-17-legacy-issue-cleanup.md # 遗留清理：cloudRenderBudget 断言恢复、forceDataSourceClampToGround 删除、isTerrainEnabled 收敛、README/CHANGELOG/TODO 链接修复
│       │   ├── 2026-12-17-turnstile-registration-and-zombie-presence.md # Turnstile 模态/发码校验/注册实时校验 + 5min 空闲挑战、30s 超时回收 token、多标签安全
│       │   ├── 2026-12-17-v3739-staged-review-and-consolidation.md # V3.7.39 暂存区审查与版本归并：挑战取消/自动轮询只读/前端竞态修复、版本统一
│       │   ├── 2026-12-17-v3740-hf-version-and-turnstile-inline.md # V3.7.39：HF 归档纳入 README 修复 V0.0.0；登录移除 Turnstile，发码按钮上方内嵌门禁通过后才可点击
│       │   ├── 2026-12-17-v3741-presence-verify-reliability.md # V3.7.39：Turnstile 弹层预热 + 验证中暂停超时回收/提交时刻判定 + 前端倒计时冻结
│       │   ├── 2026-12-17-local-docker-ai-host-gateway-fix.md # V3.7.40（过程编号）：本地 Docker AI 助手 host.docker.internal 网关放行与回环 host 回归测试
│       │   ├── 2026-12-17-mobile-page-zoom-lock.md # V3.7.40 归并（过程编号 V3.7.41）：移动端整页缩放锁（viewport + 触屏手势 + iOS gesture，保留地图双指）
│       │   ├── 2026-12-17-cesium-module-loading-and-player-roam-fix.md # V3.7.40 归并（过程编号 V3.7.42）：三维模块统一加载进度遮罩 + 人物漫游碰撞/朝向/动画修复
│       │   ├── 2026-12-17-location-search-auto-collapse.md # V3.7.40 归并（过程编号 V3.7.43）：地名搜索选中结果自动折叠与失焦、再聚焦无感展开及一键清空
│       │   ├── 2026-12-17-location-search-amap-default-and-ui-redesign.md # V3.7.40 归并（过程编号 V3.7.44）：默认高德 API 同步、捕获阶段全局失焦收起与搜索浮层卡片 UI 重构
│       │   └── 2026-12-17-v3740-staged-review-and-consolidation.md # V3.7.40 暂存区审查与版本归并：owner 会话令牌/重入守卫/动画解绑/检索代次/iOS 手势修复，五条版本记录合并为唯一 V3.7.40
│       ├── 2026-12-16/                # 高德矢量瓦片全要素提取（五层解析、WGS-84 纠偏、面板分层多选）、V3.7.38 终审归并与提交前复审（第三轮）、导入贴地异常自动降级与二维导入三维数据提示
│       │   ├── 2026-12-16-amap-full-vector-fetch.md # 高德五层解析/样式分类/精确裁剪/面板分层与测试记录
│       │   ├── 2026-12-16-3d-only-import-hint-in-2d.md # 二维视图拖入坐标重建 3D Tiles ZIP/GLB 时明确提示切换三维视图
│       │   ├── 2026-12-16-import-terrain-fallback.md # 导入贴地失败/高度异常 0 m 自动关闭真实地形并 message 提醒
│       │   ├── 2026-12-16-v3738-final-review-and-consolidation.md # V3.7.38 终审：配置登记/校园脚本几何与贴图/Georef 边界防护/高德修复/版本归并与门禁记录
│       │   └── 2026-12-16-v3738-staged-review-round3.md # V3.7.38 提交前复审（第三轮）：畸形 GLB / 无效 CRS 400 归一、高德坐标流奇数长度防护与文档同步
│       ├── 2026-12-15/                # 体积云观感回归、原生天空恢复、V3.7.36/V3.7.37 暂存区审查归并、TOC 标注兜底与 KML/WebGL 性能治理、跨引擎导入、Wayback 目录字段语义增强与瓦片网格查询、Georef 2D/3D 坐标回注扩展、V3.7.38 暂存区审查归并、校园 LOD2.5 Blender 脚本
│       │   ├── 2026-12-15-cloud-preset-v3735-and-native-sky.md # 三档观感回归 V3.7.35、shadowOnly 地面云影与恢复 Cesium 原生天空
│       │   ├── 2026-12-15-fix-large-kml-label-performance.md # KML/KMZ 默认关闭标注与双引擎标注热路径性能治理
│       │   ├── 2026-12-15-gpu-webgl-large-vector-rendering.md # OL 大图层 WebGL GPU 渲染通道、GLSL 属性名修复与标注热路径治理
│       │   ├── 2026-12-15-optimize-kml-import-and-viewport-labels.md # 大 KML 惰性样式、内部属性裁剪与 Cesium 标签视口缓存
│       │   ├── 2026-12-15-fix-toc-label-layer-name-fallback.md # TOC 矢量标注混合图层不误兜底图层名（OL/Cesium 图层级判据、文案与回归测试）
│       │   ├── 2026-12-15-v3736-staged-review-and-consolidation.md # V3.7.36 暂存区审查、缺陷修复、版本归并与门禁记录
│       │   ├── 2026-12-15-v3737-staged-review-and-consolidation.md # V3.7.37 暂存区审查（配置登记/WebGL 属性/标注预算/跨引擎保真等修复）、版本归并与门禁记录
│       │   ├── 2026-12-15-wayback-catalog-metadata-semantics.md # Wayback 目录接口职责澄清与字段语义增强（tile_url_template/tile_scheme/官方 WMTS URL）
│       │   ├── 2026-12-15-georef-vector-and-model3d-restore.md # Georef 扩展至 2D GeoJSON 与 3D GLB 坐标回注（Blender 坐标契约、3D Tiles 1.1 ZIP 与本地导入兼容）
│       │   ├── 2026-12-15-campus-fine-3d-blender-script.md # 校园正射影像 LOD2.5 精细建模 Blender 脚本与 GLB 直出记录（过程编号 V3.7.39，并入 V3.7.38）
│       │   └── 2026-12-15-v3738-staged-review-and-consolidation.md # V3.7.38 暂存区审查（3D region 包络/矢量非有限坐标/非栅格回注不误触发 TIFF 导入/进度与文案修复）、版本归并与门禁记录
│       ├── 2026-12-14/                # 当日其它日志见实际目录
│       │   ├── 2026-12-14-unified-data-import-pipeline.md # 导入统一生命周期调研、授权实施、验证与实机边界
│       │   ├── 2026-12-14-large-data-import-pipeline.md # 大数据导入进度、调度、解析/栅格预算与验证
│       │   ├── 2026-12-14-cesium-performance-grounding-rendering-implementation.md # Cesium P0–P3 基线、贴地正确性、渲染治理、预算与验证
│       │   ├── 2026-12-14-tileset-terrain-conform-and-cloud-budget.md # 3D Tiles 逐顶点贴地、云像素预算与云影同步
│       │   ├── 2026-12-14-cloud-quality-shadow-and-terrain-safety.md # 云画质、连续云影与大范围贴地安全边界
│       │   ├── 2026-12-14-cloud-horizon-depth-first-classification.md # 体积云地平线深度二元分类与射线纯深度驱动
│       │   └── 2026-12-14-v3735-staged-review-and-consolidation.md # V3.7.35 暂存区审查、CZML 回归修复、版本归并与阻断项交接
│       └── 2026-12-13/                # 本轮新增调研日志；同日其它日志见实际目录
│           ├── 2026-12-13-unified-symbolization-labeling-research.md # 统一符号化/标注调研、规范豁免与验证记录
│           ├── 2026-12-13-unified-symbolization-labeling-implementation.md # 统一表达主线实施、自动验证、性能基准与遗留边界
│           ├── 2026-12-13-portrayal-template-showcase.md # 独立模板任务：符号配方与实景预览接入
│           ├── 2026-12-13-portrayal-random-template-and-pill-radius.md # 随机入口统一、绘制面板意图优先与胶囊圆角
│           ├── 2026-12-13-kml-kmz-styled-export-roundtrip.md # KML/KMZ 带符号系统导出与再导入复现（KMZ 图标资源打包）
│           ├── 2026-12-13-portrayal-field-test-fixes.md # 实机验收修复：绘制随机失效、清除测量误删、样式页签目标与类型回归
│           ├── 2026-12-13-label-toggle-immediate-render.md # 标注开关即时渲染、右键双向绑定、KML NULL 抑制与胶囊圆角
│           ├── 2026-12-13-v3733-staged-review-and-consolidation.md # 暂存审查、缺陷回归、唯一版本整合及并行变更记录
│           └── 2026-12-13-v3733-portrayal-review-fixture.geojson # 人工验收：稳定 ID 点线面、内洞与 XYZ 高程
│
├── Architecture/                      # 架构设计文档（仅现行态）
│   ├── system-architecture.md         # 系统架构总览（五层：源码→CI/CD→部署→运行时→用户）
│   ├── cicd-pipeline.md               # CI/CD 流水线详解（五 Job 部署时序）
│   ├── deployment-relationship.md     # 部署关系与域名映射
│   ├── configuration-three-tier.md    # 三层配置架构 L1/L2/L3 全景
│   ├── ol-cesium-dual-engine.md       # 2D/3D 双引擎：切换、视图同步、URL 还原
│   ├── unified-portrayal.md           # 统一符号/标注协议、覆盖、事务、引擎编译与所有权（Mermaid）
│   ├── ol-cesium-coordinate-transform-spec.md # 双引擎视图尺度高精度双向转换实现规范（V3.6.37 自 TODO 迁入）
│   ├── basemap-source-system.md       # 底图源系统：20+ 图源、熔断回退、GCJ-02 纠偏
│   ├── basemap-catalog-redesign.md    # 底图目录统一元数据与分类重构现状（V3.7.16 本批）
│   ├── basemap-multisource-style-plan.md # 多源矢量样式（styleGroup）合成方案（V3.7.17 本批已实施）
│   ├── multi-format-data-import.md    # 多格式数据导入：拖拽加载，2D/3D 双管线
│   ├── multi-crs-parsing-and-normalization.md # 多坐标系识别、解析、遮罩确认与统一规范化架构（Mermaid）
│   ├── ai-image-georeference-reconstruction.md # AI 影像地理重建与影像矢量化：PNG/GeoJSON/GLB 三类回注 + Raster-to-Vector 全栈闭环、5×5 去鬼影/锁角 Taubin 平滑与自动分色回流（Mermaid）
│   ├── unified-data-import-pipeline.md # 外部导入任务、引擎端口、提交/补偿、统一反馈与健康（Mermaid）
│   ├── cesium-rendering-and-ground-placement.md # Cesium 帧调度、贴地恢复与资源预算现状（Mermaid）
│   ├── spatial-analysis-backend.md    # 空间分析：单端点分发，Shapely 后端 8 算子
│   ├── route-planning.md              # 路径规划：驾车/公交双管线
│   ├── cesium-planar-route.md         # 面状航线
│   ├── cesium-3d-effects.md           # 三维特效：体积云、风场、浅水叠加
│   ├── cesium-fluid-flood-simulation.md # 洪水淹没模拟：GPU 流体管线
│   ├── cesium-unified-layer-management.md # Cesium 统一图层管理
│   ├── tile-rectify-system.md         # 瓦片纠偏系统（历史稿，已迁出主链路）
│   ├── download-service.md            # 下载服务
│   ├── utility-tools.md               # 实用工具：测量、坐标拾取、罗盘
│   ├── agent-capability-system.md     # Agent 能力系统：提示词/工具/分发/执行全景（V3.7.16+）
│   ├── account-system-ai-quota.md     # 账号体系：邮箱登录、三级身份、双 AI 配额
│   ├── identity-auth-security.md      # 身份鉴权链路与安全模型（信任边界、威胁、反爬强度）
│   ├── runtime-map-token-pool.md      # 运行时地图 token 池
│   ├── ios-safari-rendering-pitfalls.md # iOS Safari 旋转图层黑块：触发条件与动效规避规约
│   ├── 2026-12-12-tdt-properties-alignment.md # 天地图矢量属性保留与派生字段对齐说明（V3.7.30）
│   ├── 2026-12-12-auth-and-remote-sublayer-boundaries.md # 认证惰性门面、Turnstile 与远程子层当前架构
│   ├── layer-action-dispatch.md       # 图层动作分发与标注能力架构（唯一权威）
│   ├── user-location-statistics.md    # 用户位置统计架构：位置短码 + IP/GPS 解析统计链路
│   └── decisions/                     # 历史重构记录（日期命名，非现行架构）
│       ├── 2026-08-02-basemap-ssot-refactor.md    # 底图单一事实源重构
│       ├── 2026-08-20-unified-basemap-selection.md # 统一底图选择
│       └── 2026-08-22-clamp-to-ground-strategy.md  # 贴地策略
│
├── Demo/                              # ⚠️ 非文档：演示归档（详见其 README.md）
│   ├── README.md                      # 演示页清单、Demo.zip 解压说明与数据目录 gitignore 声明
│   └── Demo.zip                       # 完整归档（20 个演示页 + DrawManager.js + data/ + textures/；散文件不入库）
│
├── Guide/                             # 指南文档（由根 README 拆分，原子化维护）
│   ├── project-structure.md           # 本文件：根级目录总览 + Docs 树（目录唯一权威）
│   ├── handover.md                    # 交接文档（文档地图 + 架构速览 + 代码坐标 + 坑清单）
│   ├── frontend-structure.md          # 前端完整文件树（唯一权威）
│   ├── backend-structure.md           # 后端完整文件树（唯一权威）
│   ├── CHANGELOG.md                   # 更新日志（版本记录唯一权威）
│   ├── dev-conventions.md             # 开发约定：分层边界 / 场景数据契约 / 移动端基线 / 门禁
│   ├── dev-guide.md                   # 开发指南（新增页面/API 标准流程）
│   ├── portrayal-api.md               # 统一表达接口接入：图层/要素/预览/项目与错误处理
│   ├── portrayal-manual-test.md       # 双引擎人工验收矩阵、固定数据、第三方 KML 与真机步骤
│   ├── configuration.md               # 三层配置指南
│   ├── oauth-deployment.md            # Google/GitHub/HF OAuth 部署与排错
│   ├── bot-pr-playbook.md             # 依赖机器人 PR 操作手册（Force_command §6 的命令层补充）
│   ├── ESRI_Wayback_Layers_List.md    # ESRI Wayback 196 个历史影像快照清单
│   ├── georef-ai-cropland-demo.md     # AI 影像地理重建应用案例（天地图 18 级 → AI 超分 → 耕地地块提取 → GeoJSON 矢量化，引用 frontend/public/demo/）
│   ├── compass-types-note.md          # compass/svg/types 类型说明
│   ├── vue-component-template.md      # Vue 组件视图层（.vue）与实例层（.ts）物理分离标准模板与检查清单
│   └── faq.md                         # 技术栈与 FAQ
│
├── Example_prompt.md                  # 任务启动提示词模板（目标/交付/验收四类模板）
├── Force_command.md                   # Agent 执行规范（执行原则/硬边界/验收/红线/机器人 PR）
├── README_EN.md                       # 英文版 README（全文翻译）
├── Refactor.md                        # 重构记录
└── TODO/                              # 方案与待办（入口 README.md）
    ├── README.md # 索引与状态机（唯一入口；已实现、待验收与未实施分列）
    ├── 2026-12-29-performance-ux-optimization-master-plan.md # 🟢 活跃：全栈性能、加载顺序、延迟与体验优化总纲（5 阶段 28 子项，支持跨账号交接）
    ├── perf-ux-2026-12/               # 性能优化总纲配套详尽阶段子文档（Phase 1–5）
    │   ├── phase-1-home-waterfall-and-request-dedup.md # Phase 1：首屏瀑布消除、请求去重与感知 UX（P1.1–P1.6）
    │   ├── phase-2-cesium-render-and-engine-switch.md # Phase 2：Cesium 渲染治理、冷启动并行与引擎切换（P2.1–P2.6）
    │   ├── phase-3-bundle-css-and-assets-slim.md # Phase 3：包体积/CSS 拆分、资源提示与资产清理（P3.1–P3.5）
    │   ├── phase-4-ol-import-and-interaction-perf.md # Phase 4：OL 大数据导入防冻屏、底图懒挂载与交互优化（P4.1–P4.5）
    │   └── phase-5-backend-latency-sqlite-and-nginx.md # Phase 5：后端低延迟、SQLite 锁治理、冷启动与 Nginx（P5.1–P5.6）
    ├── 2026-12-18-ui-panel-url-state-plan.md # 🟡 待批准：UI 面板树状 ID 与 URL 压缩编码状态同步方案（ui 参数 + 三阶段恢复 + 统计扩展）
    ├── 2026-12-17-mobile-page-zoom-lock-plan.md # 🔵 实施中：移动端整页缩放锁定（方案 B，已归并 V3.7.40 落地代码/测试，待真机）
    ├── 2026-12-14-v3734-acceptance-test-plan.md # V3.7.34 全功能人工验收清单（A–H 八组）
    ├── 2026-12-13-basemap-panel-bidirectional-binding-plan.md # 面板底图选择与地图引擎瓦片双向绑定（已落地，待实机验收）
    ├── 2026-12-14-unified-data-import-pipeline-plan.md # 导入架构调研与已授权实施；待实机验收
    ├── 2026-12-14-large-data-import-pipeline-plan.md # 大数据导入已实施，最终 UI/触屏实机待验收
    ├── 2026-12-14-cesium-performance-grounding-rendering-unification-plan.md # Cesium 本轮实现与文档已交付；最终 debug、性能基线与 P4 验收待续
    ├── 2026-12-13-unified-symbolization-labeling-plan.md # 已全量授权，主线实施与自动验证落地，保留实机/GPU验收及可选专项边界
    ├── bugfix-optimization-plan.md # 滚动修复主规划（历史登记不等同于有效独立任务）
    ├── proxy-ssrf-hardening-plan.md # 历史方案归档转向页（保留旧路径引用）
    ├── 2026-11-28-ogc-standard-map-services-alignment-plan.md # 历史方案归档转向页（保留旧路径引用）
    ├── 2026-11-28-remove-legacy-basemap-category-group-plan.md # 历史方案归档转向页（保留旧路径引用）
    ├── 2026-12-13-l3-architecture-debt-proposals.md # 已完成归档的旧路径转向页（V3.7.32 全量落地）
    ├── 2026-12-12-legacy-backlog-closeout-plan.md # 本轮遗留任务集中收口方案（安全 / CI / 搜索 / TOC / UI）
    ├── 2026-12-12-legacy-todo-followthrough-plan.md # 遗留第二批（引擎回归/子层透明度/Turnstile/UI令牌/认证加载）
    ├── 2026-08-20-planar-route-migration-proposal.md # 面状航线已集成（待真实地形/KMZ 实机验收）
    ├── 2026-10-17-landing-njnu-14-items-plan.md # 落地页主要视觉已实施，14 项逐项验收待完成
    ├── 2026-10-25-tileset-large-area-terrain-fit-plan.md # 地形贴合 P0/P1 已落地；P2 转逐体贴地后续方案
    ├── 2026-10-31-turnstile-auth-hardening-plan.md # Turnstile 代码已实施（默认 off，待真实配置与联调）
    ├── 2026-11-08-per-model-terrain-clamp-plan.md # 逐体真地形贴地（搁置：需数据、兼容路线和 GPU 验收）
    ├── 2026-11-13-vue-component-refactor-plan.md # 已完成归档的旧路径转向页（保留历史链接）
    ├── 2026-11-23-agent-tool-expansion-plan.md # Agent 工具扩展（代码已实施，待真实模型与双引擎验收）
    ├── 2026-11-25-auth-issuance-architecture-plan.md # 会话签发收敛（A2 已实施，待浏览器验收）
    ├── 2026-11-26-ip-city-persistence-plan.md # IP 地理中枢（M2 惰性消费已实施，待公网会话验收）
    ├── 2026-11-27-agent-capability-registry-plan.md # 已完成归档的旧路径转向页（保留历史链接）
    ├── 2026-11-27-basemap-catalog-requirements.md # 已完成归档的旧路径转向页（保留历史链接）
    ├── 2026-11-28-no-anonymous-token-plan.md # 无 token 匿名通道收敛（已实施，待端到端验收）
    ├── 2026-11-28-ogc-map-services-complete-plan.md # 已实施归档的旧路径转向页（真实图源待验收）
    ├── 2026-11-28-online-mirror-session-subset-plan.md # 在线镜像 session 子集（P1 已实施，后续校验见方案）
    ├── 2026-11-30-five-level-administrative-divisions-plan.md # 五级行政区划（实现与部署/实机验收进度见方案）
    ├── 2026-12-01-layer-geometry-metrics-plan.md # 已完成归档的旧路径转向页（保留历史链接）
    ├── 2026-12-08-sidepanel-ui-alignment-plan.md # 已完成归档的旧路径转向页（保留历史链接）
    ├── 2026-12-08-ui-primitives-plan.md # UI 原语分批建设（P0–P2 已实施，P3 与真机验收继续推进）
    ├── 2026-12-11-download-backend-restore-enhance-plan.md # 已实施归档的旧路径转向页（真实图源/配额待验收）
    ├── 2026-12-11-geotiff-ai-roundtrip-plan.md # 已实施归档的旧路径转向页（GPU 与真实影像待验收）
    ├── account-panel-ui-optimization.md # 账号面板已实施（待桌面/触屏/全屏验收）
    ├── backend-reorg-plan.md # 后端历史重构完成，转向 archive（迁出能力不重建）
    ├── cesium-toolpanel-migration-plan.md # TOC 能力已接真实 adapter，修复无效控件（待实机）
    ├── guest-identity-governance-plan.md # 游客身份治理（代码已实施，待真实会话验收）
    ├── loading-performance-optimization-plan.md # 首屏批次 1+2 已实施；批次 3 资源治理建议仍在
    ├── plan-download-async-l2-ttl.md # 异步任务/账号/L2 TTL 已实施（待真实服务验收）
    ├── plan-download-feature-git-marker.md # 已作废归档的旧路径转向页（保留历史链接）
    ├── plan-ovital-tdtkey-l2.md # 奥维密钥池和自动轮换已实施（待真实 key 验收）
    ├── remote-service-sublayer-independent-layers-plan.md # 在线子层独立渲染与透明度已实施（真实图源待验收）
    ├── route-fly-module-plan.md # RouteFly 已实施（待地形采样/漫游/TOC 实机验收）
    ├── tencent-building-import-plan.md # 腾讯建筑自动入库已实施（待真实源与双引擎验收）
    ├── OverPassApiIntegration/         # OverPass API 集成调研
    └── archive/                        # 已完成/废弃正文（28 篇；新归档保留旧入口链接）
        ├── 2026-11-13-vue-component-refactor-plan.md # Vue 范式化与大模块拆分完成记录
        └── 2026-11-27-agent-capability-registry-plan.md # Agent 注册表建设完成记录（其余历史项见 TODO 索引）
```

---

## 变更记录（本文件自身）

| 版本 | 变更 |
|---|---|
| V3.7.26 | `Scripts/` 补登记 `CheckVersionConsistency.py`；`26-12/` 目录说明补 API Key 自动回填 / 管理员配额扣减 / TODO 全量核实主题；`TODO/` 索引更新 `bugfix-optimization-plan.md` 的待办计数与三分类入口。 |
| V3.7.25 | `26-12/` 目录说明补 Agent 流式模式统一规范 / 默认 AI 思考链路 / 思考参数原样透传主题；前端树补 `agentConfig/streamPolicy.ts` 与 `tests/agent-config/`；后端树 `tests/test_agent_stream.py` 注释补流式三态、非 SSE 降级与零产出诊断覆盖面。 |
| V3.7.24 | `Scripts/` 补登记 `CheckUiConventions.py` 与 `ui-conventions-baseline.json`；`TODO/` 补登记 `2026-12-08-ui-primitives-plan.md` / `2026-12-08-sidepanel-ui-alignment-plan.md` 并标注已实施；`26-12/` 目录说明补 GeoJSON 严格合规 / 骨架屏体系 / UI 原语层 / 工具面板 UI 对齐 / 天气取点与 429 防护 / 四面板重构 / 批次版本归并主题。 |
| V3.7.17 | 架构文档核对标记随本批统一为 V3.7.17；基线 V3.7.16 已将底图定义层迁入 `common/basemap/` 并新增 `basemap-catalog-redesign.md` / `frontend/scripts/check-*.mjs`。 |
| V3.6.37 | 新增「目录治理约定」；`Scripts/archive/`、`Architecture/decisions/`、`TODO/README.md`、`Demo/README.md`、`Guide/bot-pr-playbook.md` 入库；`TODO/` 全量重列（原仅列 7/23 且含已归档项）；补齐 `Architecture/` 漏列的 `cesium-planar-route` / `download-service` / `tile-rectify-system`；`Demo/` 补 `draw_manager` / `first_person_fly` 并标注非文档 |
