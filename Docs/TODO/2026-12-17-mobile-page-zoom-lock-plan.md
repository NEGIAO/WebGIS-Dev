# 移动端整页缩放锁定方案（待用户批准）

> 状态：✅ 已完成（用户已批准并按方案 B 实施；真机验证待用户）  
> 起草：2026-12-17  
> 任务等级：L2（全局 viewport 行为变更 + 新增 TS 工具 + 测试 + 文档）  
> 依据：用户明确要求“按方案2改，保留地图双指缩放”；`Docs/Force_command.md` §1–§8、§11（移动端基线、SSOT、TDD/测试如实记录）。  
> 前置说明：本文件是 `Docs/TODO/` 中的待批准方案。只有用户明确批准后，才进入实施；实施时将按 Force_command 另写 `Docs/LLM_record/` 日志并升版本，**当前不改代码、不升版本、不写 CHANGELOG**。  
> 仓库现状：HEAD 的 CHANGELOG 顶部已有 V3.7.40（本地 Docker AI 网关联调，已提交），但 README 三处仍为 V3.7.39（提交时漏同步，属历史存量漂移）。本方案批准实施时先按规范把 README 三处补到 V3.7.40 并修正版本表行数，再将本次移动端改动作为 **V3.7.41** 追加；该修复属于补做既有提交的文档一致性，不扩大本方案范围。
> **版本归并说明（2026-12-17）**：本方案计划中的过程编号 V3.7.41 已随暂存区批次整合并入正式版本 **V3.7.40**，文中 V3.7.41 均作过程编号追溯；见 [V3.7.40 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-staged-review-and-consolidation.md)。

---

## 1. 问题分析（症状 → 根因 → 影响）

### 1.1 核心症状

手机浏览器或微信中打开 WebGIS 后，用户双击页面空白/文字区域，整页被浏览器自动放大；移动端可视区域变小，地图和面板操作困难。

### 1.2 根因

- 当前 [frontend/index.html](/WebGIS-Dev/frontend/index.html#L28-L32) 的 viewport 只写了 `width=device-width, initial-scale=1.0, shrink-to-fit=no, viewport-fit=cover`，没有 `maximum-scale=1` / `user-scalable=no`，浏览器默认允许双击缩放与捏合缩放整页。
- iOS 10+ Safari（以及 iOS 微信 WebView）会忽略 `user-scalable=no`，仅靠 meta viewport 无法完全禁止双击放大。
- 项目全局尚未安装针对触屏“整页缩放手势”的拦截层；地图本身依赖双指缩放，不能简单全局禁用所有双指手势。

### 1.3 受影响模块

- `frontend/index.html`：viewport meta。
- `frontend/src/main.ts`：应用入口，安装全局手势锁。
- 新增 `frontend/src/utils/mobileViewportLock.ts`：集中处理触屏手势判定。
- `frontend/tests/ui/mobileViewportLock.test.ts`：行为回归。
- 文档：`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/LLM_record/` 日志；版本按 L2 升至 **V3.7.40**。
- **不受影响**：Cesium/OL 地图双指缩放、页面滚动、输入框聚焦/选字、桌面端行为、生产后端与部署配置。

---

## 2. 目标 / 非目标 / 反目标

### 2.1 目标

- 手机浏览器/微信中，**整页**双击不放大、双指捏合不放大，页面维持 `initial-scale=1`。
- 地图画布上的双指缩放保持原样（Cesium / OL / 带 `data-map-canvas` 的自定义画布）。
- 微信内置浏览器和普通手机浏览器都尽可能生效；iOS 系统级辅助缩放不会被代码改写。

### 2.2 非目标

- 不禁止用户通过手机系统设置/无障碍功能主动放大。
- 不改变地图内的双击/双指缩放语义。
- 不引入配置键、不改后端/部署面。
- 不在本方案中顺手修个人 Key 配置面板乐观状态等其它问题（发现即登记到 `Docs/TODO/bugfix-optimization-plan.md`）。

### 2.3 反目标（做了即失败）

- 全局 `touch-action: none` 导致页面无法滚动或地图无法缩放。
- 拦截输入框双指/双击导致无法选字、光标定位、复制粘贴。
- 桌面端也被拦截手势，影响正常浏览器缩放或触控板操作。
- 只改 meta viewport 就说“微信 iOS 已彻底禁止缩放”（事实错误）。

---

## 3. 约束与边界

1. **Force_command 优先**：禁止 Git 写操作（commit/push/stash/reset/checkout/切分支），所有改动留工作区；本方案阶段不改任何产品代码。
2. **方案阶段只在 `Docs/TODO/` 写方案文档**，不新建 `Docs/superpowers/` 等目录（上一轮误建已撤销，工作树干净）。
3. **TDD**：新增 `.ts` 工具必须有先 RED 后 GREEN 的测试记录；没有看测试失败不得声称通过。
4. **SSOT**：版本号只在根 `README.md` 维护；CHANGELOG 保持顶部条目；结构树唯一权威为 `*-structure.md`。
5. **移动端基线**：新增逻辑先判 `pointer: coarse`；地图/表单豁免；`touchstart/touchmove/touchend` 必须 `{ passive: false }` 才能 `preventDefault`。
6. **iOS 限制如实记录**：`user-scalable=no` 在 iOS Safari/微信可能无效，方案有效性以手势拦截为准；测试方案必须分开写“Agent 已执行”与“待用户真机验证”。
7. **版本计划**：HEAD 的 CHANGELOG 已有 V3.7.40（本地 Docker AI 修复），但 README 三处停在 V3.7.39。批准实施后：① 先把 README 三处补齐到 V3.7.40 并修正版本表 3 行；② 本次移动端改动作为新的 L2 **V3.7.41** 追加（README 三处 + CHANGELOG 顶部 + 版本表 3 行）。不得把两个独立任务合并为同一版本。
8. **Mermaid 要求**：本改动涉及 ≥3 个文件协同，实施日志中须附 Mermaid 流程图（手势 → 判定 → map/input 豁免 → preventDefault）供审查。

---

## 4. 方案对比与选择

| 方案 | 做法 | 优点 | 缺点 / 风险 | 结论 |
|---|---|---|---|---|
| A 仅 viewport meta | `maximum-scale=1, user-scalable=no` | 一行改动 | iOS Safari/微信会忽略，双击放大仍会出现 | 不选，覆盖不足 |
| **B viewport + 触屏手势锁（推荐，用户已选）** | meta 固定初始缩放；安装在 `pointer: coarse` 的 `touchstart/touchmove/touchend` 拦截；地图/表单豁免 | 覆盖 Android/iOS 微信；不影响地图双指；系统辅助缩放不受影响 | 需谨慎写豁免规则与测试；手势冲突需真机验证 | **选用** |
| C 完全 fixed layout | `touch-action: none` + 禁止滚动 | 彻底“不可缩放” | 页面/地图都无法手势操作，内容不可达 | 不选，过度 |

**用户选择**：方案 B，保留地图双指缩放。

---

## 5. 详细设计（待批准后实施）

### 5.1 文件结构

| 文件 | 职责 |
|---|---|
| `frontend/index.html`（修改） | viewport meta 改为 `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover`。 |
| `frontend/src/utils/mobileViewportLock.ts`（新增） | 导出 `installMobileViewportLock(): () => void`。只在 `(pointer: coarse)` 安装；用 passive:false 监听 document 的 touch 事件；判定双击与双指；地图/表单豁免；返回幂等清理函数。 |
| `frontend/src/main.ts`（修改） | 在 `app.mount('#app')` 前调用一次 `installMobileViewportLock()`。 |
| `frontend/tests/ui/mobileViewportLock.test.ts`（新增） | Vitest 覆盖行为：双击拦截、地图双指放行、输入框放行、fine pointer 不安装、双指整页拦截、单指滚动不拦截、清理函数、index.html viewport 断言。 |

### 5.2 关键判定规则

- **启用条件**：`window.matchMedia('(pointer: coarse)').matches === true`。
- **双击判定**：`touchend` 时间间隔 `<= 320ms`，位移 `<= 30px`；第二次触发 `preventDefault()`。
- **双指判定**：`touchstart` / `touchmove` 时 `touches.length >= 2`，起手目标非豁免区域则 `preventDefault()`。
- **地图豁免**：目标命中 `.cesium-widget` / `.ol-viewport` / `[data-map-canvas]` 或其子元素 → 不拦截。
- **表单豁免**：目标命中 `input` / `textarea` / `select` / `[contenteditable=""]` / `[contenteditable="true"]` → 不拦截。
- **单指滚动**：始终不拦截。
- **清理函数**：移除监听、复位状态、重复调用安全。

### 5.3 测试矩阵（实施时先写 RED 再写 GREEN）

1. 双击空白 div → 第二次 `touchend.defaultPrevented === true`。
2. 双击 Cesium/OL 画布 → `false`。
3. 双击 input → `false`。
4. `pointer: coarse = false` → 不安装，双击 `false`。
5. 双 finger 起手地图画布 → `false`。
6. 双 finger 起手空白 div → `touchmove.defaultPrevented === true`。
7. 单指 `touchmove` → `false`。
8. cleanup 后再触发 → 无拦截。
9. 读取 `index.html` 断言 viewport 含 `initial-scale=1` / `maximum-scale=1` / `user-scalable=no`。

> 测试实现注意：Vitest 默认 node 环境，无 DOM；用轻量对象 stub `window.matchMedia` / `document.addEventListener/removeEventListener`，不要新增 jsdom 依赖（需遵守依赖变更与结构树门禁）。

### 5.4 预期限制（如实记录）

- iOS Safari / iOS 微信可能忽略 `user-scalable=no`，真正生效的是 JS 手势锁。
- 系统级字体放大 / 无障碍缩放不在本方案控制范围内。
- 必须由用户在真机微信和普通浏览器分别验证；Agent 只能做代码层自动化验证，不得声称真机通过。

---

## 6. 实施步骤（批准后才执行）

1. 写失败测试 `frontend/tests/ui/mobileViewportLock.test.ts`；运行 `npx vitest run tests/ui/mobileViewportLock.test.ts`，确认 RED。
2. 新增 `frontend/src/utils/mobileViewportLock.ts`，实现 `installMobileViewportLock()` 使测试 GREEN。
3. 修改 `frontend/index.html` viewport；`frontend/src/main.ts` 入口安装；再次跑定向测试、全量 `npm test`、`npm run typecheck`。
4. 写 L2 日志 `Docs/LLM_record/26-12/2026-12-17/2026-12-17-mobile-page-zoom-lock.md`，含 Mermaid 流程图与“Agent 已执行 / 待用户真机验证”分栏。
5. 先把 README 三处从 V3.7.39 补到 V3.7.40（版本表 3 行：V3.7.40 / V3.7.39 / V3.7.38），再把本次改动升到 V3.7.41（版本表 3 行：V3.7.41 / V3.7.40 / V3.7.39）、CHANGELOG 顶部追加 V3.7.41、frontend-structure.md、project-structure.md 同步。
6. 跑全部门禁（version/structure/documentation/config/domain/vue/ui）与平台红线扫描；记录结果；输出交接块与 commit message，**不执行 Git 写操作**。

---

## 7. 待用户操作

- 批准本方案（回复“批准”或“按方案 B 实施”）。
- 批准后，由 Agent 按第 6 节实施；完成后用户需在真机微信/浏览器中双击文字与地图双指缩放各验证一次。
