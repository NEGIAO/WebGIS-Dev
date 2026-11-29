# 2026-11-28 高级参数折叠入口 UI 重设计

- **日期与时间**：2026-11-28 18:30 – 18:36（CST）
- **任务等级**：L2（单组件视觉打磨）
- **本次版本**：V3.7.28
- **任务来源**：用户明确指出 `<summary>高级设置（仅特殊服务需要）</summary>` 视觉体验差，要求优化 UI 设计。

## 问题分析（修改后补记）

**核心症状**：折叠入口仅是一行朴素文字（并发会话已改为「高级参数 + 可选 + ChevronDown」），缺少层级、状态反馈与可点击感；默认 marker 与图标 stroke 不统一。

**根本原因**：把折叠入口当文本标签处理，未按「次级按钮」设计其命中区域、焦点态、展开态与图标状态。

**受影响模块**：`frontend/src/domains/ol/layer/components/LayerControlPanel.vue` 的 `.ogc-advanced` 折叠区。

## 修改内容

1. summary 从单标签改为三段式：品牌色小圆点 + 「高级参数」标题（600）+「仅特殊服务」胶囊徽标 + 右对齐 ChevronDown。
2. 标题、徽标、箭头语义分离：箭头 `currentColor`，stroke 2 与文字光学重量匹配；徽标改为「仅特殊服务」，比「可选」更能抑制误点。
3. 交互状态补齐：hover 浅品牌底、`:focus-visible` 2px 品牌描边、open 态边框/背景加深、箭头 150ms 旋转 180°、按下时箭头 `scale: 0.96`。
4. 同心圆角：外层 12px、summary 8px（padding 4px）；触屏 `pointer: coarse` 下 summary min-height 44px。
5. 移除高级网格的内联 `style`，改由 `.ogc-options-grid` 统一定义 grid/间距/内边距。

## 修改原因

折叠入口是低频但关键的「逃生舱」：要足够安静不抢 URL 输入，又要在需要时清晰可点、可聚焦、可理解。

## 影响范围

仅 `LayerControlPanel.vue` 模板与 scoped CSS；折叠内容、载荷与加载链零变化。

## 解决方案

沿用既有 plain scoped CSS 与品牌 CSS 变量，不引入新组件库/图标库；保留原生 `<details>/<summary>` 的无障碍语义。

## 性能指标

未实测；新增过渡仅作用于 `background-color/color/border-color/transform/scale`，无 `transition: all`。

## 测试方案

### Agent 已执行

- `vue-tsc --noEmit`：0 错误。
- 静态检查：无 `transition: all`；箭头 stroke 2；focus-visible 存在；触屏 hit area 44px；内联网格样式已移除。
- 未执行浏览器 hover/focus/active/open 逐态回放（Not verified）。

### 待用户实机验证

1. 默认态安静、展开态清晰；点击箭头区域也能折叠。
2. 键盘 Tab 到 summary 时 focus 环可见。
3. 触屏点击区 ≥44px，不与其他控件重叠。

## 变更文件清单

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`——summary 结构与局部样式
- `README.md` / `Docs/Guide/CHANGELOG.md`——版本与概要同步
- 本日志

## 遗留与风险

1. 浏览器逐态动画未实机回放。
2. 深色主题下的徽标对比度未单独测量（沿用品牌变量，理论一致）。
