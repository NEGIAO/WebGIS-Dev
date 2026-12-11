# TODO 索引（方案与待办）

> **本文件是 `Docs/TODO/` 的唯一索引入口。** 接手时先读本页，再决定打开哪一篇。
> 建立于 V3.6.37（2026-11-01）。此前该目录无索引，23 个文件平铺、13 个无状态字段，无法判断哪些还活着。

---

## 一、状态机（唯一合法取值）

每个方案文件**必须**在文件头部写明 `> 状态：<取值>`。取值只能是下列六种之一：

| 状态 | 含义 | 处置 |
|---|---|---|
| 🟢 **活跃** | 正在推进的滚动项 | 留在本目录 |
| 🟡 **待批准** | 方案完成，等用户批准（L3 禁止未批施工） | 留在本目录 |
| 🔵 **实施中** | 部分已落地，剩余项待做 | 留在本目录，须注明已完成阶段 |
| ⏸ **搁置** | 主动暂停，须写明理由与重启条件 | 留在本目录 |
| ✅ **已完成** | 全部落地 | **迁 `archive/`** |
| ⚠️ **待人工确认** | 无法从代码或文档判定 | 留在本目录，标注待查点 |

**归档判据（三重，权重从高到低）**：

1. **代码存在性**（最高）—— 方案声称新增的文件 / 函数 / 配置 key 是否真在仓库中（`grep` 实测）
2. **显式状态行**（高）
3. **完成标记**（低，**仅作辅助**）

> ⚠️ **血泪教训**：`2026-10-31-turnstile-auth-hardening-plan.md` 有 4 处 `✅`，但 `grep -ril turnstile frontend/src backend` 返回 **0 个文件** —— 那些 `✅` 是**设计决策标记**（「选定」「排除游客」），不是完成标记。**禁止按 `✅` 数量机械归档。**

---

## 二、活跃方案（本目录）

| 文件 | 状态 | 一句话 | 已完成 / 待做 |
|---|:---:|---|---|
| `bugfix-optimization-plan.md` | 🟢 活跃 | **滚动修复主规划**（P0–P3 分级），所有「顺带发现」的登记处 | 159 项待办 / 138 项已闭环（2026-12-09 全量核实，见文末「已修复 / 待完成 / 需决策」三分类） |
| `2026-11-28-online-mirror-session-subset-plan.md` | 🔵 实施中 | **在线镜像表收敛为 sessions 子集**：tracker 候选 + session 指纹双闸，剔除幽灵在线行（V3.7.16 已落地） | P1 已实施；P2（标活前校验 session_sig）待做 |
| `2026-11-28-no-anonymous-token-plan.md` | 🔵 实施中 | **废除无 token 匿名通道**：所有身份必须持有 sessions 有效 token，仅 `s=1` 前端无感签发（V3.7.16 已落地） | 已实施；应急游客开关待评估 |
| `2026-11-28-remove-legacy-basemap-category-group-plan.md` | 🟢 已实施 | **移除 legacy `category/group` 字段**：统一目录直接读 `catalogCategory`，`zBand` 承载渲染带（V3.7.16 本批） | 定义层与目录层零残留 |
| `2026-11-27-basemap-catalog-requirements.md` | 🟢 已实施 | **底图系统重构需求整理**：常驻搜索、三级菜单、图层属性定义、OL/Cesium 共享管理 | 方案与实施记录见 `Architecture/basemap-catalog-redesign.md` |
| `guest-identity-governance-plan.md` | 🔵 实施中 | 游客身份治理：require_login fail-closed + 服务端签发游客 token（限频）+ 废随机 uid + 记录 90 天清理（P1-4 三项打包，V3.7.6 已落地） | 实机八步验证待用户（含 HF Secrets 配置 `GUEST_TOKEN_SECRET`） |
| `2026-11-30-five-level-administrative-divisions-plan.md` | 🔵 实施中 | **五级行政区划扩展**（省/市/县/乡镇/村，L3）：阿里云 DataV + ruiduobao 开源接口，经 CF Worker 代理 | V3.7.21 批次已落地（含年份贯通、懒加载、虚拟聚合节点降级）；未实施层级徽标、搜索入口（T6）；待 `wrangler deploy` 与实机验证后归档 |
| `2026-12-01-layer-geometry-metrics-plan.md` | 🟢 已实施 | **图层几何属性计算**（面积/长度，L3）：TOC 右键触发，结果双写活要素与快照，贯通属性表 / 查询窗口 / 导出 | V3.7.21 已实施（OL 完整；Cesium 因矢量只读暂不开放，条件见方案 3.6） |
| `2026-12-08-ui-primitives-plan.md` | 🟢 P0 已实施 | **UI 原语层建设**（L3，不引入组件库）：3 个行为 hook + `UiDialog` + `confirm()`，6 套确认框收敛为 1 套 | V3.7.24 已实施 P0（含 `CheckUiConventions.py` 棘轮门禁）；P1–P3（UiPopover / 原生 select 迁移 / 8 态补全）待排期 |
| `2026-12-08-sidepanel-ui-alignment-plan.md` | 🟢 已实施 | **SidePanel 工具面板 UI 对齐**（L3）：`tool-panel-theme.css` 共享骨架 + 五面板迁移 | V3.7.24 已实施；实机复验（桌面 / 触屏头栏与字段对齐）待用户 |
| `2026-12-11-download-backend-restore-enhance-plan.md` | 🟢 已实施 | **瓦片下载回归主后端 + 双模式增强**（L3）：`domains/tiles/download/` 恢复、`zoom` / `resample_to_target` 二选一、基址跟随 `VITE_BACKEND_URL` | V3.7.28 已实施；HF 侧是否开放 `/api/download/*` 待用户决策（`app.py` 无条件挂载，无开关） |
| `2026-12-11-geotiff-ai-roundtrip-plan.md` | 🟢 已实施 | **GeoTIFF ↔ PNG 坐标往返**（L3）：`/api/georef/{estimate,export,restore}` + `GeorefStudio` 三段式向导，不扣配额、只做频率限制 | V3.7.28 已实施；实机全链路（导出 → 外部编辑 → 回注自动入 TOC）待用户验证 |
| `2026-11-28-ogc-map-services-complete-plan.md` | 🟢 已实施 | **OGC 标准地图服务补齐**（WMS/WMTS/MVT/XYZ 全量方案，L3） | V3.7.17 批次已实施；本文为唯一现行方案 |
| `2026-11-28-ogc-standard-map-services-alignment-plan.md` | 🔵 已被取代 | **OGC 标准地图服务对齐方案底稿**（L3） | 已由 complete-plan 取代，保留追溯；勿按本文「待批准」状态执行 |
| `2026-11-08-per-model-terrain-clamp-plan.md` | 🟡 待批准 | 3D Tiles 与多模型 GLB 逐体按真实地形高程贴地引擎（L3 架构） | 待用户批准后施工 |
| `account-panel-ui-optimization.md` | 🔵 实施中 | 账号面板 UI 优化 | 2 项已做 / 8 项待做 |
| `loading-performance-optimization-plan.md` | 🔵 实施中 | 登录页 / 首屏加载性能 | 1 项已做 / 4 项待做 |
| `plan-download-async-l2-ttl.md` | 🔵 实施中 | 下载服务异步化 + L2 缓存 TTL | 7 项已做 / 5 项待做 |
| `proxy-ssrf-hardening-plan.md` | 🔵 实施中 | 代理 SSRF 加固（S1–S4 分阶段） | S1+S2 已实施 V3.4.65；**S3 缓存治理 / S4 鉴权限流待评估** |
| `2026-08-20-planar-route-migration-proposal.md` | 🟡 待批准 | 平面路线迁移方案 | 3 项已做 / 6 项待做 |
| `2026-10-31-turnstile-auth-hardening-plan.md` | 🟡 待批准 | Turnstile 人机校验加固（`off/log/enforce` 三档） | **未实施**，代码 0 命中 |
| `cesium-toolpanel-migration-plan.md` | 🟡 待批准 | CesiumToolPanel 功能迁入统一 TOC | 未施工 |
| `plan-ovital-tdtkey-l2.md` | 🟡 待批准 | 奥维 tdtkey 密钥池化（L2） | 未施工 |
| `route-fly-module-plan.md` | 🟡 待批准 | 路线漫游 RouteFly（贴地线路 + 第一/三人称相机） | 未施工 |
| `tencent-building-import-plan.md` | 🟡 待批准 | 腾讯建筑白模抓取入库（**V3.6.37 自 Architecture 迁入**） | 未施工 |
| `2026-10-25-tileset-large-area-terrain-fit-plan.md` | 🟡 待确认 | 3D Tiles 大面积地形贴合优化（**V3.6.37 自 Architecture 迁入**） | 未施工 |
| `remote-service-sublayer-independent-layers-plan.md` | 🟡 待实施 | 在线服务子图层独立成层 + 统一排序 | 未施工 |
| `plan-download-feature-git-marker.md` | ⏸ 搁置 | 底图下载代码位置标记 | 搁置理由已失效：V3.7.28 起下载域已回归主仓（`domains/tiles/download/`），不再需要「标记代码位置」；本文件仅留作历史追溯 |
| `backend-reorg-plan.md` | ⚠️ 待人工确认 | 后端包结构重构 | 状态行称「已批准逐步执行」，但方案目标中的 `backend/utils/` **不存在**；实际结构为 `api/core/services/config/tests/scripts`。需确认是「已按变体落地」还是「未完成」 |
| `2026-10-17-landing-njnu-14-items-plan.md` | ⚠️ 待人工确认 | 南师大 14 条借鉴清单落地 LandingView | 无状态行；`LandingView.vue` 已 5379 行（基线 2930），疑似已实施但无日志佐证 |
| `OverPassApiIntegration/` | 🔵 调研 | OverPass API 集成调研目录 | 非方案文件，保留 |

---

## 三、归档方案（`archive/`）

以下方案经**代码存在性核验**确认已落地，或已明确作废。**仅迁移，未删改内容**，仍可检索。

| 文件 | 落地版本 | 核验依据 |
|---|---|---|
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

---

## 四、命名约定

本目录**历史上并存四套命名**，V3.6.37 起统一如下（**存量不改名**，避免打断 40+ 处跨文档引用）：

| 形态 | 适用 | 示例 |
|---|---|---|
| `YYYY-MM-DD-<topic>-plan.md` | **新建方案（推荐）** | `2026-11-01-docs-organization-governance-plan.md` |
| `YYYY-MM-DD-<topic>-proposal.md` | 早期提案（存量） | `2026-08-20-planar-route-migration-proposal.md` |
| `<topic>-plan.md` / `plan-<topic>.md` | 专题计划（存量） | `route-fly-module-plan.md` |
| `<topic>.md` | 无后缀（存量） | `backend-reorg-plan.md` 以外者 |

> **为何不统一改名**：这些文件被 `CHANGELOG.md`、`project-structure.md`、各期维护日志引用 40+ 处；改名会让历史引用全部失效，而历史日志按 `Force_command.md` §6 不可改写。**用索引解决「找不到」，不用改名解决「不整齐」。**

---

## 五、维护义务

1. **新增方案**：建文件 → 头部写 `> 状态：` → 在本索引第二节加一行。
2. **方案完成**：改状态为 ✅ → 迁 `archive/` → 索引移到第三节并补「核验依据」。
3. **方案废弃**：状态改 ⏸ 或直接迁 `archive/` 并注明理由，**不删除**（`Force_command.md` §2.4）。
4. **每次 L2/L3 收尾**：若本次触碰了某个方案，同步更新其状态与本表。

---

## 相关文档

| 文档 | 用途 |
|---|---|
| [`../Force_command.md`](../Force_command.md) | Agent 强制执行规范（边界 / SOP / DoD） |
| [`../Guide/handover.md`](../Guide/handover.md) | 接手导航 |
| [`../Guide/dev-conventions.md`](../Guide/dev-conventions.md) | 分层边界 / 技术约定 |
| [`../Guide/project-structure.md`](../Guide/project-structure.md) | 目录树唯一权威 |
