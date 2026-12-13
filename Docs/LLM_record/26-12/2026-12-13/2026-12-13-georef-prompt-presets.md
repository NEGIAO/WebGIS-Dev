# 坐标往返面板「提示词方向」预设与共享样例（V3.7.32）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 12:55
- **任务等级**：L2（常规 · 功能开发：新增预设数据模块 + 面板交互 + 双语语言包 + 回归单测 + 共享资源）

---

## 一、问题分析

1. **核心症状**：影像坐标往返面板（`GeorefStudio`）第 2 步只内置一条提示词，第 6 条固定为「进行超分辨率重建」。用户想改用其他编辑方向（如提取道路、提取建筑、风格化）时，必须自己改写第 6 条，且不知道该写什么。
2. **根本原因**：提示词被实现为单个 i18n 模板 `georef.prompt`，第 6 条任务描述硬编码在模板尾部，没有「任务」这一维度的可替换抽象。
3. **受影响模块**：`frontend/src/domains/common/data-import/components/GeorefStudio.{ts,vue}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`；共享资源 `frontend/public/ShareData/`。
4. **用户诉求拆解**：
   - 把「道路提取 + 绘图风格 + 非道路透明」固化为可直接选用的方向；
   - 「多搞几个」方向，要贴合 AI 识图/生图能力与 GIS/RS 应用；
   - 交互要求「点击就可以切换提示词并复制」；
   - 把用户实测的 `HENU_道路提取.tif` 放入共享文件夹的合适位置。

---

## 二、修改内容

1. **新增预设数据模块** `frontend/src/domains/common/data-import/utils/georefPromptPresets.ts`：
   - 定义 `GeorefPromptPresetId`（8 个方向）、`GeorefPromptPreset`（`labelKey` / `hintKey` / `taskKey` / `icon`）；
   - `GEOREF_PROMPT_PRESETS` 按「重建 → 提取 → 分类 → 风格」排序，首项为默认；
   - `resolveGeorefPromptPreset()` 未知 id 回落默认项。
2. **`GeorefStudio.ts` 装配改造**：
   - 新增 `promptPresets`、`activePromptPresetId`、`activePromptPreset`；
   - `promptText` 改为两级插值：先渲染 `georef.promptTask.<id>`，再把结果注入 `georef.prompt` 的 `{task}`；
   - 新增 `selectPromptPreset(id)`：切换 + 复制 + 成功提示（复用 `copyToClipboard`，其内部已含 `execCommand` 降级且不抛异常，故不额外造错误分支）。
3. **`GeorefStudio.vue` 模板与样式**：
   - `.platform-list` 与 `.prompt-box` 之间插入 `.prompt-preset-block`（标签 + `.prompt-preset-row` 芯片行）；
   - 芯片 `role`/`aria-pressed`/`title` 齐备，图标用 Lucide 组件（禁止 emoji，见 §3）；
   - 新增 `.prompt-preset-*` 样式（边框 + `focus-visible` + `active` 实底），`@media (pointer: coarse)` 命中区 ≥40px。
4. **双语语言包**：`georef.prompt` 第 6 条改 `{task}`；新增 `promptPresetLabel`、`promptPresetCopied`、`promptPreset.*`（8）、`promptPresetHint.*`（8）、`promptTask.*`（8），中英各 26 键。
5. **回归单测** `frontend/tests/georef/georefPromptPresets.test.ts`（4 例）：id 唯一与默认项、未知 id 回落、双语三键完整性、占位符括号配对与白名单。
6. **共享样例**：`HENU_道路提取.tif`（2,090,832 B）放入 `frontend/public/ShareData/河南大学金明校区/`，与既有 `HENU_超分重建前/后.tif`、`Henu_动漫风格.tif` 同目录；运行 `node scripts/generate-sharedata-manifest.mjs` 重新生成 `manifest.json`（11 → 12 条）。
7. **外部平台首选高亮**：第 2 步平台列表把 `GPT-image（ChatGPT）` 前置为首项并加「推荐」徽标 + 实底品牌色（`.platform-chip--recommended` / `.platform-chip-badge`），其余平台按原顺序后置；列表下方新增 `platformRecommendHint` 说明首选理由（生图质量与细节还原最好、有免费额度、支持高分辨率输出），`platformRecommended` 提供中英「推荐 / Recommended」徽标文案。

---

## 三、修改原因与影响范围

- **原因**：把「提示词怎么写」的隐性知识固化为可点选的产品能力，降低用户使用外部多模态模型做 GIS/RS 编辑的门槛；同时保证任何方向下第 1–5 条硬约束逐字不变——这是坐标回注不失真的前提。
- **影响范围**：仅影像坐标往返面板第 2 步的提示词区域与其语言包；不触及导出/回注链路、后端 `/api/georef/*`、鉴权、底图链路与 URL 参数。
- **共享资源**：新增样例文件会使前端 `dist` 增加约 2.0 MB（与既有样例同量级，`public/` 原样拷贝）；`.tif` 在本仓库按普通 blob 追踪（既有 `.tif` 均为 `100644`，无 LFS 指针），本次保持一致。

---

## 四、解决方案与数据流向

设计取舍：

| 方案 | 说明 | 结论 |
|---|---|---|
| A. 在 `GeorefStudio.ts` 内直接堆 8 条模板 | 改动集中 | ✗ 该文件已 648 行，违反 §3「禁止在既有文件内堆叠业务逻辑」 |
| B. 任务描述写死在 TS 常量（不走 i18n） | 实现最简 | ✗ 破坏 en-US 体验，且与全仓 i18n 约定不符 |
| **C. 独立预设模块 + i18n 三键 + 两级插值** | 数据与渲染分离，新增方向零改组件 | ✅ 采用 |

```mermaid
flowchart LR
    subgraph 预设层
        P["GEOREF_PROMPT_PRESETS<br/>(8 方向 · id/labelKey/hintKey/taskKey/icon)"]
        R["resolveGeorefPromptPreset(id)<br/>未知 id → 默认项"]
    end
    subgraph 装配层
        S["activePromptPresetId (ref)"]
        S --> R
        R --> T1["t(promptTask.&lt;id&gt;, {w,h,ratio,res,gw,gh})"]
        T1 --> T2["t(georef.prompt, {..., task})"]
        T2 --> TXT["promptText（1–5 条硬约束 + 第 6 条任务）"]
    end
    subgraph 交互层
        CHIP["芯片点击"] --> SEL["selectPromptPreset(id)"]
        SEL --> S
        SEL --> CP["copyToClipboard(promptText)"]
        CP --> MSG["message.success(已切换并复制)"]
    end
    L[("locales zh-CN / en-US<br/>promptPreset · promptPresetHint · promptTask")] -.-> T1
    L -.-> CH
    CH["芯片文案 / 悬停说明"] -.-> CHIP
```

---

## 五、性能指标

未实测（纯前端静态数据与一次剪贴板写入，无性能敏感路径）。

---

## 六、测试方案

### Agent 已执行

| 检查 | 命令 | 结果 |
|---|---|---|
| 前端类型 | `cd frontend; npx vue-tsc --noEmit` | 0 错误（exit 0） |
| 新增/改动文件 ESLint | `npx eslint georefPromptPresets.ts GeorefStudio.{ts,vue} locales/{zh-CN,en-US}/misc.ts --max-warnings=0` | exit 0 |
| 预设单测 | `npx vitest run tests/georef` | 2 files / 12 tests passed（含新增 4 例） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 820 条目 / 0 漏登记 / 0 幽灵（新模块已登记） |
| 共享资源清单 | `node scripts/generate-sharedata-manifest.mjs` | 11 → 12 条，`HENU_道路提取.tif` 已收录 |

### 待用户实机验证

1. 打开「影像坐标往返」面板第 2 步：确认芯片行出现 8 个方向，默认高亮「超分重建」。
2. 逐个点击芯片：确认提示词框第 6 条随之变化，且第 1–5 条逐字不变；每次点击应弹出「已切换提示词方向并复制」，粘贴到外部平台验证内容一致。
3. 选「道路提取」后导出 PNG → 外部平台执行 → 回注：确认透明背景被识别（应提示「已识别透明背景」）且道路位置与底图对齐。
4. 移动端（触屏）：确认芯片命中区 ≥40px、字号可读。
5. 共享资源：在数据导入的共享资源入口确认出现 `HENU_道路提取.tif` 并可正常加载。

---

## 七、变更文件清单

- `frontend/src/domains/common/data-import/utils/georefPromptPresets.ts`：**新增**预设清单与解析函数。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：装配两级插值、方向状态与切换复制动作。
- `frontend/src/domains/common/data-import/components/GeorefStudio.vue`：芯片行模板与样式（含触屏基线）；平台列表首项 `GPT-image（ChatGPT）` 加「推荐」徽标与实底高亮。
- `frontend/src/locales/zh-CN/misc.ts`：`georef.prompt` 第 6 条改 `{task}`，新增 28 键（含平台推荐徽标与说明）。
- `frontend/src/locales/en-US/misc.ts`：同上（英文）。
- `frontend/tests/georef/georefPromptPresets.test.ts`：**新增** 4 例回归。
- `frontend/public/ShareData/河南大学金明校区/HENU_道路提取.tif`：**新增**样例（2.0 MB）。
- `frontend/public/ShareData/manifest.json`：重新生成（12 条）。
- `Docs/Guide/frontend-structure.md`：登记 `georefPromptPresets.ts`。
- `Docs/Guide/CHANGELOG.md`、`README.md`、本日志：版本 V3.7.32 收口。

---

## 八、遗留与风险

1. 预设任务描述是「经验文案」，不同模型（Gemini / GPT / 千问 / 豆包 / 混元）对「非道路透明」的遵循度存在差异；若实测某方向普遍不达标，应按模型微调该条文案而非改硬约束。
2. 方向选择当前只存组件内存，刷新后回到默认「超分重建」；若用户反馈需要记忆，可后续接入 `localStorage`（与列宽持久化同一模式）。
3. 芯片行共 8 项，窄屏下会折行至 2–3 行；已用 `flex-wrap` 与 ≥40px 命中区兜底，但面板高度会增加，属可接受取舍。
4. 共享资源新增 2.0 MB 二进制会使前端构建产物与仓库体积同步增长；如需瘦身可后续改为压缩后样例或外链。
