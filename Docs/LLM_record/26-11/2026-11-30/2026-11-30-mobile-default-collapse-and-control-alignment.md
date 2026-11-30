# 移动端图层面板默认折叠 + 双引擎控件组底边对齐比例尺（V3.7.24）

- **日期与时间**：2026-11-30 10:40
- **任务等级**：L2（默认值变更 + 定位修正 + 文档 + 版本号）
- **任务来源**：用户要求：① 移动端 layer switch 默认处于折叠状态；② OL / Cesium 移动端 map control group 的底端与左侧比例尺对齐（附截图）。
- **版本**：V3.7.23 → V3.7.24

---

## 一、问题分析

### 1.1 症状与根因

| # | 症状 | 根因 |
|---|---|---|
| S1 | 移动端首次进入地图，图层面板展开，占据右上角视野 | `LayerControlPanel.ts:237` `isPanelCollapsed = ref(false)` 为硬编码，未区分设备/视口 |
| S2 | 右侧竖列控件组底边高于左侧比例尺底边（截图肉眼可见不齐平） | 两端控件组在触屏档 `bottom:30px` + `transform: scale(0.8)` + `transform-origin: right center`；缩放以垂直中心为锚，视觉底边上移 `0.1 × 控件高度 ≈ 15px`。比例尺无 transform，底边仍在 30px |

### 1.2 事实基线（已读代码确认）

- OL 比例尺：`MapContainer.vue:614-617` 桌面 `bottom:8px`；移动端 `@media (max-width:768px)` 改 `bottom:30px; left:4px`。
- Cesium 比例尺：`cesium-navigation.css:8-12` `bottom:30px`；窄屏隐藏（`@media screen and (max-width:700px)`），但仍以 30px 为对齐基线。
- OL 控件组：`MapControlsBar.vue:571-590` 触屏档 `bottom:30px; right:10px; transform:scale(0.8); transform-origin:right center`。
- Cesium 控件组：`CesiumContainer.vue:496-510` 触屏档同款 `bottom:30px; right:10px; scale(0.8); transform-origin:right center`。
- V3.7.19 把锚点从中心改为 `right center`，目的是让展开为横向长条时视觉右边距恒为 10px —— 该诉求只需保留「右锚」，**不需要垂直中心锚**。

### 1.3 方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 默认折叠 | 按 `(max-width:768px), (pointer:coarse)` 初始化 `isPanelCollapsed=true` | 与 CSS 移动端判据同源；首屏不再闪一下展开态；用户仍可点胶囊展开 | 桌面触屏笔电（粗指针+宽屏）也默认折叠 | **选定**（与移动端样式判据一致，可接受） |
| B 仅 onMounted 后置折叠 | 在 `onMounted` 里设置 | 改动小 | 首帧展开再折叠，闪烁 | 否决 |
| C 调整 `bottom` 补偿缩放 | 把控件组 `bottom` 从 30px 改到 15px | 一行 | 依赖于控件组高度，展开/收起高度变化时又错位；脆弱 | 否决 |
| **D 改缩放锚点为 `right bottom`** | 保留右锚，底边固定在 30px | 与比例尺底边严格齐平；展开态也保持右缘 10px；不依赖元素高度 | 无 | **选定** |

### 1.4 影响范围

- OL：图层面板初始折叠态、MapControlsBar 触屏档缩放锚点。
- Cesium：coordinate-display 触屏档缩放锚点。
- 不动：比例尺、鹰眼图、图层逻辑、后端、配置、数据源注册。

---

## 二、模块关系

```mermaid
flowchart LR
    A["移动端首屏"] --> B["isPanelCollapsed 初始值<br/>媒体查询判定"]
    B --> C["折叠胶囊"]
    D["比例尺 bottom:30px"] --> E["控件组 bottom:30px<br/>+ scale(0.8)"]
    E -->|"origin: right center（旧）"| F["视觉底边上移 ≈15px ❌"]
    E -->|"origin: right bottom（新）"| G["视觉底边 = 30px ✅"]
```

---

## 三、修改内容

| # | 文件 | 改动 |
|---|---|---|
| 1 | `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | `isPanelCollapsed` 初始值按 `matchMedia('(max-width: 768px), (pointer: coarse)')` 判定，移动端首屏即折叠 |
| 2 | `frontend/src/domains/ol/components/MapControlsBar.vue` | 触屏档 `transform-origin: right center` → `right bottom`，注释说明与比例尺底边对齐 |
| 3 | `frontend/src/domains/cesium/components/CesiumContainer.vue` | 同上，`.coordinate-display` 触屏档锚点改 `right bottom` |
| 4 | 文档 | README 三处 V3.7.24、CHANGELOG、本日志 |

## 四、修改原因 / 五、影响范围

- 用户明确要求移动端默认折叠与控件底边对齐；截图为证。
- 两引擎控件组保持同一套定位规则，避免双引擎行为漂移。

## 六、解决方案

1. 先落本文档，再改代码（§3）。
2. 默认值用 CSS 同源的媒体查询判定，避免 JS `ontouchstart` 在桌面触屏笔电上误判。
3. 缩放锚点改 `right bottom`：保留 V3.7.19 的右缘 10px 约束，同时把底边钉在 30px。
4. 版本号 +1，跑门禁。

## 七、性能指标

纯初始化值与 CSS 定位改动，无新增请求或监听。未实测帧率。

## 八、测试方案

### 8.1 Agent 已执行

| 项 | 结果 |
|---|---|
| 事实核查 | 已读两端比例尺与控件组的 bottom/transform 值，确认 15px 偏差来源 |
| `python Scripts/CheckStructureTree.py` | 772/772，漏登记 0、幽灵 0 ✅ |
| `python Scripts/CheckConfigRegistry.py` | B1~B4 + F1~F3 全绿 ✅ |
| `npx vue-tsc --noEmit` | exit 0，0 报错 ✅ |
| `python Scripts/CheckVueParadigm.py frontend/src` | 73 组件全通过 ✅ |
| `python Scripts/CheckDomainDeps.py frontend/src` | 跨域依赖 0 ✅ |
| 平台红线自查 | REDLINE-CLEAN（`maxRayDist` 误报已排除）；生产基线正常 ✅ |
| 浏览器截图 | **未执行**：Chrome DevTools MCP 的 profile 被占用，连接失败；不声称已复核 |

### 8.2 待用户实机验证

1. 390×844 触屏设备模式首次进入：图层面板为折叠胶囊，点击后展开、再点收起。
2. 桌面 1280×800 细指针：面板仍默认展开（不受影响）。
3. OL 与 Cesium 各切一次：右侧控件组底边与左侧比例尺底边齐平（截图同款视角）。
4. 点开坐标显示使控件组展开为横条：右缘仍为 10px，底边仍齐平。
5. 真机复验（F12 不算通过）。

## 九、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | 移动端默认折叠 |
| `frontend/src/domains/ol/components/MapControlsBar.vue` | 触屏缩放锚点改 right bottom |
| `frontend/src/domains/cesium/components/CesiumContainer.vue` | 同上 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本 V3.7.24 |
| 本日志 | 分析、方案、测试与交接 |

## 十、遗留与风险

1. 桌面触屏笔电（粗指针 + 宽屏）会命中 `(pointer: coarse)`，面板默认折叠；与移动端样式判据一致，属预期。
2. 用户此前手动展开过面板并刷新时，刷新会回到默认折叠（无持久化），符合「默认折叠」语义。
3. Cesium 窄屏比例尺本身隐藏，底边对齐以 30px 基线为准，无法肉眼比照。

## 十一、收尾核对（DoD）

- [x] 先分析后实施
- [x] 六项门禁已跑且通过
- [x] 未新建逻辑文件
- [x] 日志已创建
- [x] README 三处版本号 V3.7.24、CHANGELOG 已追加
- [x] 无文件增删，结构树无需同步
- [x] 交接块已输出

---

## 十二、交接块

- **本次版本**：V3.7.24（2026-11-30） · **任务等级**：L2
- **一句话结论**：移动端图层面板首屏默认折叠为胶囊；OL/Cesium 控件组缩放锚点改 `right bottom`，底边与比例尺齐平。
- **改动文件**：`frontend/src/domains/ol/layer/components/LayerControlPanel.ts`、`frontend/src/domains/ol/components/MapControlsBar.vue`、`frontend/src/domains/cesium/components/CesiumContainer.vue`、`README.md`、`Docs/Guide/CHANGELOG.md`、本日志
- **日志路径**：`Docs/LLM_record/26-11/2026-11-30/2026-11-30-mobile-default-collapse-and-control-alignment.md`
- **门禁结果**：结构树 ✅ / 配置登记 ✅ / vue-tsc ✅ / 范式 ✅ / 域依赖 ✅ / 红线 ✅
- **待用户操作**：设备模式 390×844 确认首屏折叠、点击胶囊可展开；OL/Cesium 各确认控件组底边与比例尺齐平；坐标展开态右缘仍 10px；真机复验。
- **遗留与风险**：桌面触屏笔电（粗指针+宽屏）也默认折叠；折叠态无持久化，刷新回到默认；Cesium 窄屏比例尺隐藏，按 30px 基线对齐；未自行截图。
- **下一步建议**：真机确认后统一提交 V3.7.19–V3.7.24 六批未提交改动。

```
V3.7.24

summary:
移动端图层面板默认折叠，双引擎控件组底边与比例尺齐平。

1、- isPanelCollapsed 按窄屏/粗指针媒体查询初始化，移动端首屏即胶囊，无闪烁。
2、- OL/Cesium 触屏控件组 transform-origin 改 right bottom，底边钉在 30px 与比例尺齐平。
3、- README/CHANGELOG/日志同步，六项门禁全绿。
```
