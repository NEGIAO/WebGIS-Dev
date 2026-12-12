# 修复移动端图层面板：搜索出结果后分页与工具行「变透明」

> **版本归并说明（2026-12-12）**：按用户明确指令，本批暂存区改动统一归并为正式版本 **V3.7.29**。本文正文中的 V3.7.30 为开发期内部迭代号，**不代表已发布版本**（正式版本号一律以根 README 为准）；正文内容不改写，仅作追溯链。归并与 Code Review 记录见 [2026-12-12-v3730-batch-consolidation-and-review.md](../2026-12-12/2026-12-12-v3730-batch-consolidation-and-review.md)。

- **日期与时间**：2026-12-11 16:20
- **任务等级**：L2（移动端 UI 缺陷修复，2 文件 + 版本与文档同步）
- **版本**：V3.7.29 → **V3.7.30**

---

## 问题分析

**核心症状**（用户真机报告）：移动端在地点搜索**出结果之后**，图层面板里的两处 UI 变成「透明的」——结果列表下方的分页行（`上一页 / 1 / 2 / 下一页`）与工具行（高清渲染 / 底图排序 / 经纬线 / 瓦片网格 / 收起）失去了面板背景，像直接浮在地图上。

**根本原因**：触屏档给面板写了**固定高度**。

```css
/* 修复前（LayerControlPanel.vue 移动端块） */
.layer-switcher { height: calc(33px + 32px + 40px + 4px*2 + 6px*2); } /* = 125px */
```

搜索出结果后，`LocationSearch` 会插入三块新内容：结果列表（`max-height: 210px`）+ 扣费条（~30px）+ 分页（~34px），内容总高约 330px。而 `.location-search` 作为 flex 子项，其 `min-height: auto`（自动最小尺寸 = 内容高度）不允许被压到内容以下，于是：

1. 面板的 125px 盒子被内容撑破；
2. `.main-row { flex: 1; min-height: 0 }` 被压到 0，它内部的工具行（`flex: 0 0 40px`）**溢出到 `.main-row` 之外**；
3. `.layer-switcher` 与 `.main-row` 都没有 `overflow: hidden`，溢出的分页与工具行**继续画在面板背景之外**——即画在地图上。

**为什么表现为「透明」而不是「消失」**：工具行的背景是 `rgba(255, 255, 255, 0.12)`（12% 白蒙层，原本用来在深绿面板上做一层很淡的托底）。这层蒙层在深绿底上正常，一旦离开面板落到地图上就等于不可见；分页按钮虽然是白底，但失去面板框后只剩几个孤立白块，页码 `#4f6157`（深灰绿）压在地图绿色上同样读不出。用户看到的就是「变透明了」。

**受影响模块**：`frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（面板容器）、`frontend/src/domains/ol/search/components/LocationSearch.vue`（结果列表与分页）。

**为什么之前没暴露**：V3.7.25 令牌化时把「三行压进 125px」当成设计目标，并为自定义 URL / Cesium 叠加开关补了 `:has()` 解除固定高度——但**没有为「搜索结果」补同一条逃生口**，而搜索结果是同一面板里唯一能把高度撑到 330px 的内容。

---

## 修改内容

| # | 文件 | 改动 |
|:--:|---|---|
| 1 | `LayerControlPanel.vue` | 触屏档 `.layer-switcher` 的 `height: calc(...)` → **`min-height: calc(...)`**，并注明「125px 是下限而非固定值」及溢出机制 |
| 2 | `LayerControlPanel.vue` | `.layer-switcher.is-collapsed` 补 `min-height: 0`（否则折叠胶囊被托到 125px） |
| 3 | `LayerControlPanel.vue` | `:has(.custom-url-wrapper)` / `:has(.cesium-overlay-toggles)` 的 `height: auto` 保留，注释改为「显式声明 + 兜底」 |
| 4 | `LayerControlPanel.vue` | 新增 `.layer-switcher :deep(.page-text) { color: rgba(255,255,255,.86) }`：页码原色 `#4f6157` 是给浅底设计的，深绿面板上对比度不足 |
| 5 | `LocationSearch.vue` | 新增触屏媒体查询：`.result-list { max-height: min(210px, 32vh) }`；`.page-btn` 补 `min-height: 40px` / `min-width: 64px` / `padding: 8px 12px`、字号 13px |

---

## 修改原因

1. **这是硬性视觉缺陷**：两行 UI 在真机上等于不可用（看不清、点不准），不是审美问题。
2. **「固定高度 + 内容可变」是结构性隐患**：同类问题已因自定义 URL / Cesium 开关触发过一次（`:has()` 补丁）。改成 `min-height` 是从根上消除这一类溢出，而不是再补第三条 `:has()`。
3. **顺带的对比度与触屏目标**：页码颜色与 26px 高的分页按钮都在同一块 UI 上，属同一缺陷的组成部分（看不清 / 点不准），一并按 `Force_command §3` 的移动端基线（≥40px）收口。

---

## 影响范围

- **图层面板（触屏档）**：常态高度仍是 125px（三行 + 两道间距 + 上下内距之和恰好等于该值），**桌面端未改动**；有搜索结果时面板向下生长。
- **搜索组件**：仅新增触屏档约束，桌面端结果列表仍是 210px 上限。
- **未触及**：面板宽度与鹰眼避让（`calc(100vw - 152px)`）、`.custom-select-dropdown` 的定位与 `z-index` 提层、搜索链路逻辑与配额文案。

---

## 解决方案

**方案对比**

| 方案 | 做法 | 取舍 |
|---|---|---|
| A. 再补一条 `:has(.result-list)` | 与现有两条 `:has()` 同构 | 选择器要穿过子组件作用域（Vue scoped 会给 `:has()` 内部选择器也加 scope 属性，`.result-list` 属子组件，需 `:deep()` 且行为依赖编译器版本），且仍是「一处内容一条补丁」 |
| **B. `height` → `min-height`（选用）** | 125px 变下限 | 一处改动覆盖所有「内容会变高」的场景（搜索结果、未来新增行），常态外观不变；无选择器作用域风险 |
| C. 加 `overflow: hidden` | 裁掉溢出 | 会连带裁掉绝对定位的底图下拉（`.custom-select-dropdown`），必须放弃 |

**面板不出屏**：改用 `min-height` 后，长列表会把面板顶出屏幕下沿，故对结果列表加 `min(210px, 32vh)` 上限——横屏矮机（`max-height: 500px` + `pointer: coarse`）同样命中该档。

---

## 性能指标

未实测，无性能影响（纯 CSS 布局属性变更）。

---

## 测试方案

**Agent 已执行**

| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 机制复现（修复前） | 最小复现页复刻面板 CSS（固定 `height` + 结果列表 + 分页 + 工具行），Chrome 截图 | 面板深绿背景在扣费条处**截断**，结果列表 / 分页 / 工具行全部悬在地图条纹上，工具行几乎不可见——与用户描述一致 |
| 机制验证（修复后） | 同上改为 `min-height`，截图 | 三者全部落在连续面板背景内 |
| 移动视口复验 | Chrome 设备模拟 `390x844x2, mobile, touch` + 新增的 `32vh` 收口与 40px 按钮 | 面板连续、不超出视口；分页按钮 40px 高；页码可读 |
| 前端类型 | `npx vue-tsc --noEmit` | 0 错误 |
| 前端 lint | `npx eslint`（2 个改动文件） | 0 问题 |
| UI 约定门禁 | `python Scripts/CheckUiConventions.py` | 通过，硬编码色值仍 976（基线 990） |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | 通过（见下「附带修复」） |

**待用户实机验证**

1. 手机（或 DevTools 移动模拟）打开图层面板 → 搜索一个会返回多页的地点 → 确认**分页行与工具行仍在深绿面板内**，不再浮在地图上。
2. 确认页码 `1 / 2` 在深色底上清晰可读，分页按钮点得准。
3. 收起面板（折叠胶囊）→ 确认胶囊仍是原来的小尺寸（`min-height: 0` 生效），没有被托到 125px。
4. 清空搜索（无结果）→ 确认面板回到与鹰眼图齐平的 125px。
5. 横屏矮屏（或 `max-height: 500px`）再搜一次，确认面板不超出屏幕下沿。

---

## 附带修复：版本一致性此前已失守

排查时发现 `CheckVersionConsistency` **当前是失败状态**：上一个提交 `4ba8f9d4b 简化操作逻辑，坐标信息自动填充` 只提交了 `CHANGELOG.md`（首条 V3.7.29）与前端文件，**没有提交 `README.md` / `Docs/README_EN.md`**，于是 README 三处仍停在 V3.7.28。本次随版本升到 V3.7.30 一并补齐：README 三处 → V3.7.30，版本表恢复为 3.7.30 / 3.7.29 / 3.7.28 三行（此前缺 3.7.29 行），英文 README 同步。

---

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 固定高度改 `min-height`、折叠态清零、页码对比度由宿主适配 |
| `frontend/src/domains/ol/search/components/LocationSearch.vue` | 触屏档结果列表高度收口 + 分页按钮 40px 触屏目标 |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.30 条目 |
| `README.md` | 三处版本号 + 版本表 3 行（补回 3.7.29 行） |
| `Docs/README_EN.md` | 同上（英文） |
| `Docs/LLM_record/26-12/2026-12-11/2026-12-11-fix-mobile-layer-panel-overflow.md` | 本日志 |

---

## 遗留与风险

1. **面板长高后可能遮挡地图控件**：结果列表最多 210px（或 32vh），面板底部约在 400px 处；窄屏手机上会压住右侧中部控件。当前无自动收起策略，若用户觉得碍事，可后续加「选中结果后自动折叠结果列表」。
2. **未做真机复验**：本轮为 Chrome 设备模拟 + 最小复现页验证。`Force_command §3` 要求「整页缩小类问题必须真机复验」——本条不属于整页缩小类，但面板高度变化仍建议真机过一眼（已在待验证项 1–5 列出）。
3. **`32vh` 依赖视口高度**：移动端浏览器地址栏伸缩会改变 `vh`，极端情况下列表高度会跳变一次（可用 `dvh` 进一步收敛，但需确认目标浏览器基线，暂未引入）。
