# 2026-12-13 修复 ExtentPicker 模板读取 tocWired 未定义

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号（V3.7.39）与阶段验证结果保留作过程记录，最终修复和验证见 [终审日志](2026-12-13-v3732-final-review-and-release-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 15:56
- **任务等级**：L2（Bug 修复）

## 一、问题分析

### 核心症状

浏览器控制台持续告警：

```
ExtentPicker.vue:110 [Vue warn]: Property "tocWired" was accessed during render but is not defined on instance.
```

出现在 `MapDownloader` 内嵌的 `ExtentPicker`（瓦片下载面板「从图层取范围」）。

### 根本原因

`ExtentPicker.ts` / `CesiumExtentPicker.ts` 采用 class 实例作为 `defineComponent.setup()` 的返回值：

```ts
setup(props, ctx) { return new Instance(props, ctx); }
```

Vue 3 的渲染上下文**只解析 setup 返回对象的自有可枚举属性**；定义在类原型上的 getter 不在 `setupState` 中。而 `tocWired` 在两份逻辑层中都只声明为 `public get tocWired()`（ExtentPicker.ts:205 / CesiumExtentPicker.ts:134），因此模板 `:110` / `:106` 读取时判定为未定义。

**实际影响不仅是控制台噪音**：该表达式决定空态文案——`tocWired` 恒为 undefined 会永远走 `t('extent.fromTocUnwired')`（「未接线」），即使注入器已就绪、实际已接线，用户也会看到错误提示。

### 为什么其它同名 getter 没报错

`disabled` / `allowFile` / `allowToc` / `tocExtentSources` 同时也是 props；模板按「props 优先」解析到 props 值，因此不触发告警。`tocWired` 没有对应 prop，是唯一的纯原型 getter，所以暴露了这一模式缺陷。

### 受影响模块

| 模块 | 影响 |
|---|---|
| `common/components/ExtentPicker.ts` | 二维选择器状态源（根因之一） |
| `common/components/CesiumExtentPicker.ts` | 三维选择器状态源（同源缺陷，同一修复） |
| 两个 `.vue` 模板 | 消费方，本身正确，无需修改 |

### 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A（选定） | 把 `tocWired` 从原型 getter 改为自有 `computed` 字段 | 一处语义不变、模板可解析、保持响应式；与同类 `previewStyle` 写法一致 |
| B | 在模板里改用方法调用 `isTocWired()` | 丢失计算缓存，且要改两个模板；方法同样需在自有属性上 |
| C | 在 `setup` 返回时把 getter 展开成普通对象 | 需重构 Instance 暴露方式，牵涉所有字段，风险过大 |

## 二、修改内容

1. `common/components/ExtentPicker.ts`：`tocWired` 由原型 getter 改为自有 `computed<boolean>` 字段，保留原三分支判定（注入器 / 模块注册表 / 地图）。
2. `common/components/CesiumExtentPicker.ts`：同源修复（三维选择器同样在模板读取 `tocWired`）。
3. `frontend/tests/extent/extentTocSources.test.ts`：增 2 例回归（两份逻辑层均须为自有 `computed`，且不得再出现 `public get tocWired`）。
4. 版本与文档：README 三处、CHANGELOG、本日志。版本号按 §5 顺延至 V3.7.39（实施期间并行会话占用 V3.7.38）。

## 三、修改原因

`setup()` 返回 class 实例时，Vue 模板渲染上下文只查 setup 返回对象的自有属性；原型 getter 不在其中。该缺陷同时导致告警与错误的空态文案，属功能性 bug，不只是控制台噪音。两个选择器同源，必须一起修，否则三维侧仍会复发。

## 四、影响范围

- 二维 `ExtentPicker`（瓦片下载、坐标往返面板）与三维 `CesiumExtentPicker` 的「从图层取范围」空态判定。
- 选择器其它能力（框选、上传、文件解析、候选枚举）零改动。
- 模板、注入链路、状态注入方均未改。

## 五、解决方案

选定候选 A：最小改动、保持响应式、与同文件既有 `computed` 字段（`previewStyle` 等）写法一致。未采用模板改方法调用（缓存丢失 + 要改两处模板）或重构 setup 暴露方式（牵连全部字段）。

## 六、性能指标

未实测（仅状态暴露方式调整，判定逻辑不变且 `computed` 自带缓存）。

## 七、测试方案

### Agent 已执行

- `npm --prefix frontend test -- tests/extent/extentTocSources.test.ts`：23 例通过（含本次 2 例）。
- `npm --prefix frontend test`：30 文件 / 254 例全部通过。
- `npm --prefix frontend run typecheck`：`vue-tsc --noEmit` 0 错误。
- `python Scripts/CheckStructureTree.py`：漏登记 0 / 幽灵条目 0。
- `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全绿。
- 未执行实机浏览器验证（沙盒不跑 Vite），待用户按下方步骤验证。

### 待用户实机验证

1. 打开瓦片下载面板 → 「从图层取范围」→ 展开列表。
2. 预期：控制台不再出现 `tocWired` 告警；有候选时显示图层清单，无候选且已接线时显示「暂无可取范围的图层」而非「图层读取器未连接」。
3. 三维模式重复一次（`CesiumExtentPicker`）。

> 用户日志中另有一条 `d-bg2_1.png` preload 未使用警告，属资源预加载声明与实际使用不匹配，与本次模板状态缺陷无关，未纳入本次范围。

## 八、变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/components/ExtentPicker.ts` | `tocWired` 改为自有 computed |
| `frontend/src/domains/common/components/CesiumExtentPicker.ts` | 三维同源修复 |
| `frontend/tests/extent/extentTocSources.test.ts` | 新增 2 例模板可见性回归 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-picker-toc-wired.md` | 本日志 |
| `Docs/Guide/CHANGELOG.md` | V3.7.39 条目 |
| `README.md` | 版本号三处 + 版本演进表 |

## 九、遗留与风险

1. 该 class 实例作为 `setup` 返回值的模式在项目中多处使用；其它**纯原型 getter**（非 prop 同名）若被模板直接读取，可能存在同类隐患。本次仅修用户实际触发的 `tocWired`，未做全局扫描（按 §2.5 不越权扩大范围），建议另立 L2 审计。
2. 版本号因并行会话连续占用 V3.7.38 顺延至 V3.7.39；README/CHANGELOG 已按现状收口。
3. 工作区存在其他并行会话未提交改动，本次仅修改上表所列文件，未执行任何 Git 写操作。
