# 2026-12-17 移动端整页缩放锁

> **版本归并说明（V3.7.40）**：本日志过程编号 V3.7.41 保留作追溯，正式版本号已并入 **V3.7.40**（本批暂存区唯一版本）；归并说明见 [V3.7.40 暂存区审查与版本归并日志](2026-12-17-v3740-staged-review-and-consolidation.md)。

## 日期与时间

2026-12-17 21:10（UTC+8）

## 任务等级

L2 常规（全局 viewport 行为变更 + 新增 TS 工具 + 测试 + 文档）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：手机浏览器/微信中双击文字或空白区域，整页被浏览器自动放大，可视区域变小；用户要求固定移动端视图，不允许整页缩放，同时保留地图双指缩放。
- **根本原因**：`frontend/index.html` viewport 仅声明 `width=device-width, initial-scale=1`，浏览器默认允许双击/捏合整页缩放；iOS Safari/微信忽略 `user-scalable=no`，只改 meta 不足以覆盖全部终端。
- **受影响模块**：`frontend/index.html`、`frontend/src/main.ts`、新增 `frontend/src/utils/mobileViewportLock.ts`、新增回归测试、README/CHANGELOG/结构树/TODO 台账。
- **不受影响**：Cesium/OL 地图双指缩放、页面单指滚动、输入框选字与光标、桌面浏览器手势、后端与部署配置。

## 修改内容

1. `frontend/index.html`：viewport 改为 `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover`。
2. `frontend/src/utils/mobileViewportLock.ts`（新增）：导出 `installMobileViewportLock(): () => void`，仅 `(pointer: coarse)` 设备安装 `touchstart/touchmove/touchend` 非被动监听；双击（320ms/30px）与非豁免双指 `preventDefault()`；地图画布（`.cesium-widget`/`.ol-viewport`/`[data-map-canvas]`）与表单控件（input/textarea/select/contenteditable）豁免；单指滚动不拦截；返回幂等清理函数。
3. `frontend/src/main.ts`：在 `app.mount('#app')` 前安装一次。
4. `frontend/tests/ui/mobileViewportLock.test.ts`（新增）：9 项断言覆盖双击拦截、地图双指放行、表单双击放行、桌面不安装、地图双指 touchstart 放行、整页双指拦截、单指滚动放行、清理幂等、viewport meta 契约。
5. 文档：README 三处先补 V3.7.40 存量漂移再升 V3.7.41；CHANGELOG 新增 V3.7.41；frontend-structure.md、project-structure.md、TODO 方案与索引同步。

## 修改原因

- 用户明确选择方案 B：viewport + 触屏手势锁，保留地图双指缩放。
- iOS 无障碍限制必须如实处理：系统级放大不禁止；代码只阻止页面自身双击/捏合造成的整页缩放。

## 影响范围

- 前端全局入口与移动端手势：仅触屏设备安装；桌面端零介入。
- 地图画布手势保留；表单交互保留；单指滚动保留。
- 版本与文档：V3.7.41（V3.7.40 为已提交但 README 漏同步的存量，已先补齐）。

## 解决方案

- 采用方案 B（见 [方案文档](../../TODO/2026-12-17-mobile-page-zoom-lock-plan.md)）。
- 方案 A（仅 meta）不选：iOS Safari/微信忽略 `user-scalable=no`。
- 方案 C（全禁 touch）不选：会破坏地图与滚动，属过度限制。

```mermaid
flowchart TD
    A[Touch 事件 touchstart/touchmove/touchend] --> B{pointer: coarse?}
    B -- 否 --> Z[不安装任何拦截]
    B -- 是 --> C{命中地图或表单豁免?}
    C -- 是 --> D[放行完全不 preventDefault]
    C -- 否 --> E{双击或双指?}
    E -- 是 --> F[preventDefault 阻止整页缩放]
    E -- 否 --> G[单指滚动放行]
    F --> H[页面维持 initial-scale=1]
    D --> I[地图双指/表单手势正常]
```

## 测试方案

### Agent 已执行

- TDD：先写 `frontend/tests/ui/mobileViewportLock.test.ts` 并确认 RED（模块未找到）；实现后 9/9 PASS。
- 因本机 `node_modules/vitest@5.1.2` 运行所有既有测试均报 `TypeError: Cannot read properties of undefined (reading 'config')`（连最小 smoke 与仓库原有 `uiPrimitives.test.ts` 都同样失败），临时在系统临时目录安装 `vitest@5.1.1` 用于验证，**未改动项目依赖或 lockfile**：`vitest@5.1.1 run tests/ui/mobileViewportLock.test.ts` → 9 passed；`vitest@5.1.1 run` 全量 → **98 files / 758 tests passed**。
- `npm run typecheck` ✅；`npx eslint src/utils/mobileViewportLock.ts src/main.ts tests/ui/mobileViewportLock.test.ts` ✅ 零输出。
- 门禁：`CheckVersionConsistency` ✅ V3.7.41 三处一致 / `CheckStructureTree` ✅ / `CheckDocumentation` ✅ / `CheckConfigRegistry` ✅ / `CheckDomainDeps` ✅ / `CheckVueParadigm` ✅ / `CheckUiConventions` ✅。
- **未执行 Git 写操作**；改前工作树干净（HEAD `cc0fffb93`）。

### 待用户实机验证

- 微信内打开页面，双击文字/空白：页面应保持 1:1，不自动放大。
- 普通手机浏览器重复上述验证。
- 在地图画布双指缩放：地图应正常缩放，页面本身不应缩放。
- 输入框双击选字/光标定位正常；单指上下滚动正常。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/index.html` | viewport 固定 initial/maximum scale 并声明 user-scalable=no |
| `frontend/src/utils/mobileViewportLock.ts` | 移动端手势锁工具（新增） |
| `frontend/src/main.ts` | 挂载前安装手势锁 |
| `frontend/tests/ui/mobileViewportLock.test.ts` | 9 项回归（新增） |
| `README.md` | 三处版本先补 V3.7.40 存量再升 V3.7.41，版本表 3 行 |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.41 条目 |
| `Docs/Guide/frontend-structure.md` | 入口与 utils 树同步 |
| `Docs/Guide/project-structure.md` | 日志与方案索引同步 |
| `Docs/TODO/2026-12-17-mobile-page-zoom-lock-plan.md` | 方案状态改为实施中 |
| `Docs/TODO/README.md` | TODO 索引状态同步 |
| 本日志 | 完整分析、实施与验证记录 |

## 遗留与风险

- iOS Safari/微信忽略 `user-scalable=no`，实际生效依赖 JS 手势锁；系统级无障碍缩放不在控制范围。
- 项目依赖中的 Vitest 5.1.2 在本机不能运行任何测试（基线问题，非本任务引入），已如实记录；本任务用临时 Vitest 5.1.1 验证，不修改项目依赖。
- 真机微信/浏览器未由 Agent 验证，必须由用户按「待用户实机验证」四步确认。
- 未执行 Git 写操作；所有改动留工作区待用户审查。

## 🔁 交接块

- **本次版本**：V3.7.41（2026-12-17）
- **任务等级**：L2
- **一句话结论**：移动端整页双击/双指缩放已锁定，地图双指与表单手势保留；前端 758 项全绿，待真机验收。
- **改动文件**：见「变更文件清单」。
- **日志路径**：Docs/LLM_record/26-12/2026-12-17/2026-12-17-mobile-page-zoom-lock.md
- **门禁结果**：版本 ✅ / 结构树 ✅ / 文档 ✅ / 配置登记 ✅ / 域依赖 ✅ / Vue 范式 ✅ / UI 约定 ✅；前端 98 files / 758 tests 通过（临时 Vitest 5.1.1），typecheck/eslint 通过。
- **待用户操作**：真机微信/浏览器按四步验证；自行暂存并提交（Agent 未执行 Git 写）。
- **遗留与风险**：Vitest 5.1.2 本机基线失败；系统辅助缩放不受控；真机待验。
- **下一步建议**：若用户确认本方案有效，真机问题反馈后再决定是否调整阈值（320ms/30px）或豁免选择器。

**Commit message**：

```text
V3.7.41

summary:
移动端固定视图：禁止整页双击/双指缩放，保留地图双指缩放

1、- index.html viewport 固定 initial-scale=1/maximum-scale=1 并声明 user-scalable=no，覆盖支持该声明的浏览器
2、- 新增 mobileViewportLock.ts：pointer:coarse 触屏设备安装非被动 touch 监听，拦截整页双击/双指；地图画布与表单控件豁免，单指滚动放行
3、- main.ts 挂载前安装一次；新增 9 项定向单测覆盖地图/表单/桌面/清理/viewport 契约
4、- README/CHANGELOG/结构树/TODO 同步 V3.7.41（并补齐 V3.7.40 README 存量漂移），前端 758 项测试、typecheck、eslint 与全部门禁通过
```
