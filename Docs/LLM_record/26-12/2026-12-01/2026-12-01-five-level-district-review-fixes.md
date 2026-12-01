# 2026-12-01 五级行政区划暂存区 Code Review 修复（V3.7.22）

- **日期与时间**：2026-12-01 10:40
- **任务等级**：L2（跨 9 个前端文件的行为修复 + 文档 SSOT 对齐）
- **任务来源**：用户要求按规范 code review 暂存区（V3.7.21 批次），并在审阅结论后要求「全部修复」。
- **规范依据**：`Docs/Force_command.md` §2.1（禁 Git 写）、§2.8（禁静默降级）、§4（SSOT）、§5（版本号）、§6（日志）；`Docs/Guide/dev-conventions.md`（分层边界、数据源注册前置、视觉层次、移动端基线）。
- **被审批次**：[V3.7.21 五级行政区划扩展](../26-11/2026-11-30/2026-11-30-five-level-administrative-divisions.md)

---

## 一、问题分析

### 1. 核心症状

1. 行政区划面板选择 2018 年后，树按 2018 重建，但 OL / Cesium 加载的矢量仍是 2023 数据。
2. 搜索关键词生效时展开县级节点，乡镇子节点「闪一下」即消失；再次搜索后完全为空。
3. TOC 重命名行政区图层后，属性面板来源名仍是初始名。
4. 子节点加载失败时界面无任何反馈，只留控制台告警。
5. 瓦片网格调试层配色被改为红色，但文件注释仍写「淡青白 / 亮青」，且该改动未登记在 CHANGELOG。
6. 实施日志称「搜索入口走 Worker JSON」，与代码（本地 `filterTreeNodes`）和 CHANGELOG 矛盾；方案状态在 `project-structure.md` 仍为「🟡 待批准」。

### 2. 根本原因

| 症状 | 根因 |
|---|---|
| 年份不生效 | `districtYear` 只在 `useTOCStore.loadDistrictChildren` 被读取；`DistrictManager` 与 Cesium facade 各自硬编码 `year=2023` / 默认参数，状态未贯通 |
| 子节点丢失 | 搜索态 `filterTreeNodes` 用 `{...node}` 生成**节点副本**，模板渲染副本；`load-children` 把副本回传，`loadDistrictChildren` 直接写副本，原树 `childrenLoaded` 永不置位，`computed` 重建副本后子节点消失 |
| 来源名陈旧 | `resolveDistrictQuery` 用实时名算 `displayName` 只用于兜底字段，`buildQueryEnvelope` 仍读 `source.name`（注册时的 `layerName`） |
| 失败不可见 | `catch` 只 `console.warn`，未写入任何可渲染状态 |
| 文档漂移 | 实施阶段先写日志/方案、后调整实现范围，缺少回写环节；`project-structure.md` 的注释与方案头部未同步 |

### 3. 受影响模块

`domains/common/district/`（契约与客户端）、`common/layer-tree/stores/useTOCStore`、`ol/services/DistrictManager`、`ol/components/AdministrativeDivision{Panel,TreeNode}`、`cesium/.../useCesiumSceneFacade`、`ol/composables/useMapTileGridOverlay`（仅注释）、文档三处。

### 4. 方案选型

| 方案 | 结论 |
|---|---|
| A. 面板把 year 透传到各调用方 payload | 否：三个调用点（面板选择 / TOC 定位 / 控制面板）需同步改，易漏 |
| B. 各引擎读取同一 store 状态 | **选用**：OL 侧 `DistrictManager` 本就持有 `tocStore`；Cesium 侧新增 common store 引用（不违反域门禁），一处状态两处消费 |
| C. 搜索态改为「不复制节点、用可见性标记」 | 否：需重写过滤与渲染，超出本次修复范围 |

---

## 二、修改内容

1. **年份贯通**：`DistrictManager.loadBoundary` 与 `useCesiumSceneFacade.focusDistrictByAdcode` 读取 `tocStore.districtYear`，透传给 `fetchDistrictGeoJson` 与 `sourceUrl`；默认值统一为 `DEFAULT_DISTRICT_YEAR`。
2. **懒加载写入规范节点**：`loadDistrictChildren` 先 `findNodePath` 定位原树节点再写 `children / childrenLoaded / childrenLoading`，参数由副本改读 `target`。
3. **搜索态自动展开收敛**：`AdministrativeDivisionTreeNode` 的 `autoExpand` 监听不再展开「`expandable && !childrenLoaded`」的节点，避免一次关键词变更对 Worker 打出上百请求且展开为空；用户点击仍触发懒加载。
4. **层级判定改按 adcode**：`annotateStaticTree` 由「按树深度」改为 `districtLevelOf(node.value)` 优先，父级名称按节点自身 `level` 从路径中取。修复直辖市区县（北京市→东城区）与省直辖县级市被误标为「市」、导致 tree 查询 `level` 参数错误的问题；`expandable` 改为「非村级且非 100000 伪根」。
5. **静态骨架 `childrenLoaded` 语义修正**：按实际子级初始化（有子级即视为已加载），展开省/市不再重复请求 Worker 并用远端列表覆盖静态树；仅无子级的县级节点在展开时拉乡镇。
6. **查询信封来源名**：`buildQueryEnvelope({ ...source, name: displayName }, ...)`。
7. **失败可见**：`DistrictTreeNode.childrenError` + 树节点「加载失败」标签（`--danger-dark`），再次展开即重试。
8. **契约收敛**：新增 `DistrictGeoJsonEnvelope`（Worker 顶层 `featureCount / geometryType / geometryTypes`），移除 3 处 `as any`；`DISTRICT_TREE_LEVELS` / `DISTRICT_LEVEL_TO_TREE` / `DEFAULT_DISTRICT_YEAR` / `DISTRICT_YEAR_OPTIONS` 收为契约常量，store 的 `LEVEL_SEQUENCE` / `LEVEL_SINGULAR` / `LEVEL_PLURAL` 与面板年份数组改为引用常量。
9. **客户端健壮性**：`getEnvelope` 支持相对基址（`new URL(..., origin)`）、非 JSON 响应给出带路径的错误、错误信息携带路由。
10. **瓦片网格配色**：保留用户指定的警示红（`rgba(165,13,13,.4)` / `rgb(226,3,3)`），仅修正与之矛盾的注释。
11. **文档对齐**：CHANGELOG 新增 V3.7.22；README 三处版本同步；方案状态与验收项标注未实施部分；V3.7.21 日志纠正搜索描述；`project-structure.md` 状态改 🔵 并补 `26-12/` 日志目录；`frontend-structure.md` 中 `district/` 归位。

## 三、修改原因

- 年份不贯通属功能语义错误：同一面板同时控制树与图层，两者必须同源。
- 副本写入属数据一致性缺陷：不修则搜索态懒加载永久失效，且无报错。
- 来源名与注释不一致属契约失真，会让后续维护者按注释理解错误。
- 契约常量与文档 SSOT 属规范第 4 条硬要求，且本次 review 已确认三处漂移。

## 四、影响范围

- 行政区划面板（年份、懒加载、失败态）、OL / Cesium 边界加载、TOC 查询信封、瓦片网格调试层注释。
- 后端业务代码、数据库、部署面、配置 key：**零改动**。
- 未新增依赖，未改 Worker（外部仓库）。

## 五、验证与门禁

| 项目 | 结果 |
|---|---|
| `python Scripts/CheckStructureTree.py` | ✅ 777 / 777，漏登记 0、幽灵 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ catalog 162 key、前端 VITE_ 13 个 |
| `python Scripts/CheckVueParadigm.py frontend/src` | ✅ 73/73 |
| `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 四向违规 0 |
| `npx vue-tsc --noEmit` | ✅ exit 0 |
| `npx eslint <改动文件>`（无 `--fix`） | ✅ 0 问题 |

**未验证**：Worker `/api/district/*` 尚未 `wrangler deploy`，五级链路无法端到端验证；未做浏览器实机验证，点/面样式、触屏 40px、年份切换的实际效果均未声称通过。

## 六、遗留与风险

- 跨层级搜索 UI 仍未接线（`searchDistricts` / `queryDistrictByPoint` 全仓 0 消费者），见 `bugfix-optimization-plan.md` T6。
- 层级徽标（方案 §4.2）未实施，已在方案与 TODO 索引中标注。
- 面板搜索仍只覆盖已加载节点：用户在搜索框输入乡镇名不会命中未展开层级，属 T6 范围。
- 网格标签颜色（`#f4fbff` / `#7de0ff`）未随线条改红，如需统一需另行指定。

## 七、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/district/fiveLevelDistrictTypes.ts` | 新增契约常量与 `DistrictGeoJsonEnvelope` |
| `frontend/src/domains/common/district/fiveLevelDistrictClient.ts` | 类型化信封、基址兜底、错误信息、年份默认值 |
| `frontend/src/domains/common/layer-tree/stores/useTOCStore.ts` | 规范节点写入、失败态、常量引用 |
| `frontend/src/domains/ol/services/DistrictManager.ts` | 年份贯通、信封来源名 |
| `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` | 年份贯通、`await/then` 统一、低层判断去重 |
| `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.{ts,vue}` | 失败态、自动展开收敛、对比度修正 |
| `frontend/src/domains/ol/components/AdministrativeDivisionPanel.ts` | 年份选项改引用常量 |
| `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts` | 仅注释与红色配色对齐 |
| `Docs/Guide/CHANGELOG.md` / `README.md` / `project-structure.md` / `frontend-structure.md` | 版本与文档 SSOT |
| `Docs/TODO/2026-11-30-five-level-administrative-divisions-plan.md` / `Docs/TODO/README.md` | 状态与验收项标注 |
| `Docs/LLM_record/26-11/2026-11-30/2026-11-30-five-level-administrative-divisions.md` | 纠正搜索描述 |
| 本日志 | 审查与修复记录 |
