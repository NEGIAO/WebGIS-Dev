# 2026-11-28 高级参数折叠入口视觉重构（按 make-interfaces-feel-better）

- **日期与时间**：2026-11-28 18:30 – 18:42（CST）
- **任务等级**：L2（单组件视觉重构，无逻辑变更）
- **本次版本**：V3.7.29
- **任务来源**：用户提供 `https://github.com/jakubkrehel/make-interfaces-feel-better` 并明确指出 UI 仍糟糕，要求重新设计。

## UI Review

- **Mode**：full
- **Scope**：`frontend/src/domains/ol/layer/components/LayerControlPanel.vue` 的 `.ogc-advanced` 折叠入口与高级参数网格。
- **Framework / styling**：Vue 3 SFC，项目既有 plain scoped CSS 与品牌 CSS 变量；未引入第二套样式系统。
- **Boundary**：只评审自定义底图面板中的高级参数入口；未评审整个地图 UI。

| Category | Evidence inspected | Result |
|---|---|---|
| Typography | summary 文本、徽标、字段标签 | 1 finding（已修） |
| Surfaces | `.ogc-advanced` 容器、summary、chevron 容器、网格 | 2 findings（已修） |
| Animations | hover / open / active transition 声明 | 1 finding（已修） |
| Icons | ChevronDown stroke / currentColor / 状态 | 1 finding（已修） |
| Performance | transition 属性、重绘范围 | Clear |

### Findings

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| HIGH | `LayerControlPanel.vue` `.ogc-advanced summary` | 绿底绿字、文字与徽标对比度低，实际截图里像一块色块 | 中性白底卡片、`--text-primary` 深色标题、中性徽标；open 态仅边框/阴影微强化 | Surfaces + Typography：结构用边框、层级靠明度；避免同色系低对比 |
| MEDIUM | `.ogc-advanced-chevron` | 箭头直接贴在文字旁，无独立命中区，旋转像原生三角 | 24×24 独立圆角容器，`margin-left:auto`，hover/open 时品牌微染，箭头 180° 旋转 | Icons + Minimum Hit Area：图标获得稳定光学中心与状态反馈 |
| MEDIUM | `.ogc-advanced summary` | hover/open 只用品牌绿，焦点态不够清晰 | `:focus-visible` 2px 品牌描边 + 2px offset；hover 改中性底，箭头容器才变绿 | Motion restraint + focus 可见性；状态不只靠颜色 |
| LOW | `.ogc-options-grid` | 内联 `style="display:grid;..."` 与组件样式体系割裂 | 移入 scoped CSS `.ogc-options-grid`，统一 padding | 样式系统一致性 |
| LOW | `.ogc-advanced` transition | 多属性过渡倾向 | 精确限定 `border-color / background-color / box-shadow / transform / scale` | Performance：避免 `transition: all` |

### Considered but Rejected

| Location | Candidate | Rejected because |
|---|---|---|
| `summary` | 换成 `SlidersHorizontal` 图标开头 | 该入口低频，图标会抢 URL 主路径注意力；小圆点已足够建立层级 |
| `.ogc-advanced` | 整块使用品牌绿底 | 实测截图中与地图顶栏同色系，对比度差；已改为中性白底 |
| Chevron | 用 CSS 三角替换 Lucide 图标 | 项目已全局使用 Lucide；保持一套图标语言，stroke 2 与标题 600 匹配 |

## 修改内容

1. 容器改中性卡片：白底 0.92、1px 中性边框、轻阴影；open 态白底 + 品牌边框。
2. 标题用 `--text-primary`，徽标用 `--text-secondary` 与中性底；品牌色只在 hover/open/focus 的小面积反馈出现。
3. 箭头包进 24×24 圆角容器，右对齐；hover/open 时容器与箭头同步变色，展开旋转 180°。
4. summary 40px（触屏 44px）命中区；`:focus-visible` 清晰描边。
5. 高级字段网格样式从内联迁到 scoped CSS。

## 修改原因

上一版虽然信息架构对了，但仍沿用品牌绿作为主色，实际渲染成「绿底绿字」，违背对比度与层级原则。此版把色彩预算压到最小，只用于状态反馈。

## 影响范围

仅一个 Vue 组件模板与 scoped CSS；运行逻辑、提交载荷、OGC 能力零变化。

## 解决方案

沿用既有 CSS 变量与原生 `<details>/<summary>`，不新增依赖；通过明度、间距、状态色而非文案堆叠建立层级。

## 性能指标

未实测；过渡仅限合成/绘制属性，未使用 `transition: all` 与 `will-change`。

## 测试方案

### Agent 已执行

- `vue-tsc --noEmit`：0 错误。
- `CheckStructureTree.py`：770/770。
- Vite 构建到 `dist-preview2`：成功（4800 modules）。
- 浏览器实机预览（guest 账号 → 底图 → URL 入口）：
  - 默认态截图：`C:/Users/NEGIAO/AppData/Local/Temp/ogc-summary-redesigned.png`
  - 展开态截图：`C:/Users/NEGIAO/AppData/Local/Temp/ogc-summary-open.png`
- 观察结果：默认态标题清晰、徽标退后、箭头获得独立命中区；展开态箭头正确旋转，字段网格正常展开。

### 待用户实机验证

1. 键盘 Tab 聚焦时的 2px focus 环。
2. 深色主题下的中性白底（沿用主题变量，理论上一致）。
3. 触屏 44px 命中区在不同机型上的手感。

## 变更文件清单

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`
- `README.md` / `Docs/Guide/CHANGELOG.md`
- 本日志

## 遗留与风险

1. 中性白底在深色主题下依赖全局主题变量覆盖，未实机测深色主题。
2. `dist-preview2/` 为临时预览构建目录，不应提交。
