# 2026-12-01 修复「市辖区」等虚拟聚合节点无法加载（V3.7.23）

- **日期与时间**：2026-12-01 10:55
- **任务等级**：L2（数据层过滤 + 树节点可选性，跨 4 个前端文件）
- **任务来源**：用户截图反馈「所有的市辖区都是无法请求的」（行政区划树：开封市 → 市辖区 410201，选中无响应/报错）。
- **规范依据**：`Docs/Force_command.md` §2.8（禁静默降级）、§4（SSOT）、§5（版本号）、§6（日志）。

---

## 一、问题分析

### 1. 症状

行政区划树中出现「市辖区」（如开封市 `410201`），点击后边界请求失败，无法加载任何图层。

### 2. 排查与实测证据

| 检查 | 结果 |
|---|---|
| 静态树 `public/adcode_tree.json` 是否含「市辖区」 | **0 条**（开封市的子级直接是龙亭区 410202 等真实区县） |
| 上游 Worker `/api/district/tree?level=counties&province=河南省&city=开封市` | 返回 `[{"name":"市辖区","code":"410201"}, 龙亭区 410202, …]` —— **市辖区来自上游** |
| 阿里云 DataV `areas_v3/bound/410201.json` / `410201_full.json` | **404**（对照：`410202.json` → 200） |
| 上游 `/tree?level=towns&county=市辖区` | `data: []` —— 无下级乡镇 |
| 上游 `/tree?level=cities&province=河南省` | 含「省直辖县级行政区划」`419000`；其下级为济源市 `419001`（真实） |
| 静态树中的虚拟聚合 | 新疆「自治区直辖县级行政区划」`659000`，12 个真实下级 |
| DataV `419000.json` / `659000.json` | 均 **404** |

### 3. 根因

1. 上游把「市辖区」当作**县级条目**返回，而它只是「本市各城区」的聚合占位：无独立边界、无下级乡镇。
2. V3.7.21 的静态树标注把所有节点 `childrenLoaded` 置 `false`，展开开封市时会向 Worker 请求县级列表并用远端结果**覆盖**静态子级，于是 `410201` 进入树。
3. 树节点只按 `expandable` 决定是否显示展开箭头，未区分「有编码但不可加载边界」的虚拟聚合节点，选中即触发 `loadBoundary('410201')` → 404。

### 4. 方案选型

| 方案 | 结论 |
|---|---|
| A. 让 410201 可用（回落到父级 410200 边界） | 否：与父节点重复，语义误导 |
| B. 全部剔除虚拟节点 | 否：「自治区直辖县级行政区划」下有 12 个真实县级市，剔除会丢数据 |
| C. 占位节点剔除 + 聚合节点降级为分组 | **选用**：按「有无真实下级」分别处理 |

---

## 二、修改内容

1. **契约层**（`fiveLevelDistrictTypes.ts`）：新增 `VIRTUAL_DISTRICT_NAMES`、`isPlaceholderCountyName()`（仅「市辖区」）、`isVirtualDistrictName()`（三种聚合名）。
2. **数据层**（`fiveLevelDistrictClient.ts`）：`fetchDistrictTree` 在规范化阶段剔除「市辖区」，真实区县不受影响。
3. **树节点**（`useTOCStore.ts`）：`DistrictTreeNode` 新增 `selectable`；静态树标注与懒加载子节点均按 `isVirtualDistrictName` 置 `false`。
4. **交互**（`AdministrativeDivisionTreeNode.ts` / `.vue`）：`selectable === false` 的节点点击只展开、不派发 `select`；节点行显示「分组」标记，避免「点了没反应」的困惑。
5. **文档**：CHANGELOG V3.7.23、README 三处版本同步、本日志。

## 三、修改原因

- 虚拟聚合节点是**上游数据结构问题**，不应由用户承担：点选必然 404，属确定性缺陷而非网络波动。
- 剔除与降级分开处理，既消除死节点，又保留真实下级的可达性。
- 在数据层（唯一 Worker 入口）过滤，保证任何调用方都不会再拿到「市辖区」。

## 四、影响范围

- 行政区划树（县级列表、点击行为、分组标记）、OL/Cesium 边界加载入口。
- 后端、Worker、配置 key：**零改动**。
- 静态树未改动（本就无「市辖区」）。

## 五、验证

| 项目 | 结果 |
|---|---|
| `vue-tsc --noEmit` | ✅ exit 0 |
| `eslint`（改动文件） | ✅ 0 问题 |
| 上游真实区县乡镇查询（龙亭区） | ✅ 返回街道列表，未被过滤误伤 |
| 上游「省直辖县级行政区划」下级 | ✅ 返回济源市，分组可展开 |

**未验证**：未做浏览器实机点击复验（Agent 不声称交互通过）；需用户刷新后确认「市辖区」已消失、新疆「自治区直辖县级行政区划」可展开且显示「分组」。

## 六、遗留与风险

- 若上游后续为「市辖区」提供真实边界（可能性低），需重新评估剔除策略。
- 省直辖县级行政区划的 `419000` 目前仅在上游 cities 列表出现，静态树已有真实城市，实际不可达；标记逻辑为防御性保留。

## 七、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/district/fiveLevelDistrictTypes.ts` | 虚拟节点名单与两个判定函数 |
| `frontend/src/domains/common/district/fiveLevelDistrictClient.ts` | 县级占位剔除 |
| `frontend/src/domains/common/layer-tree/stores/useTOCStore.ts` | `selectable` 字段与标注 |
| `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.ts` | 分组节点点击只展开 |
| `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.vue` | 「分组」标记与样式 |
| `Docs/Guide/CHANGELOG.md` / `README.md` | V3.7.23 |
| 本日志 | 排查与修复记录 |
