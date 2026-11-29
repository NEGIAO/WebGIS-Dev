# 2026-11-28 自定义底图表单收敛

- **日期与时间**：2026-11-28 18:24 – 18:30（CST）
- **任务等级**：L2（UI 交互收敛，无运行逻辑架构变更）
- **本次版本**：V3.7.27
- **任务来源**：用户反馈：OGC 参数暴露过多，普通用户最多填 URL 与可选样式 URL；高级参数应默认收起。

## 问题分析（修改后补记）

**核心症状**：V3.7.26 把 9 个 OGC 高级参数与 URL、样式 URL 平铺在同一面板，首屏认知负担过高。绝大多数用户只需 URL（+ 矢量样式 URL），剩余参数均可由自动探测与服务默认值决定。

**根本原因**：把「能力完整性」误当作「默认可见性」，没有按使用频率分层。

**受影响模块**：`frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（自定义服务表单）。

## 修改内容

1. 默认首屏只保留：① 服务地址输入框（自动识别 XYZ / WMS / WMTS / MVT）+ 加载按钮；② 可选样式地址（仅矢量瓦片需要）。
2. 服务类型、STYLES、VERSION、CRS、INFO_FORMAT、TileMatrixSet、格式、WMTS Style、XYZ 行序 9 项收入 `<details class="ogc-advanced">` 折叠区，默认关闭。
3. 折叠区标题改为「高级设置（仅特殊服务需要）」，summary 使用现有品牌色 hover 与 150ms `background-color/color` 过渡（无 `transition: all`）。
4. 折叠容器 9px 圆角，内部 summary 6px 圆角，遵循 `outerRadius = innerRadius + padding` 的同心圆角原则。
5. 所有高级参数仍保持空值 = 自动探测/服务默认，不改变 V3.7.26 的 OGC 运行逻辑。

## 修改原因

把高频路径压到 2 个输入，降低误填概率；高级能力仍在「需要时可达」，不牺牲 OGC 完整性。

## 影响范围

仅 OL 自定义底图面板模板与局部 CSS；提交载荷与加载器零变化。

## 解决方案

采用原生 `<details>/<summary>`，不引入新状态、不新增依赖；沿用项目既有 plain scoped CSS 与品牌变量。

## 性能指标

未实测；折叠区默认不渲染内容，DOM 与首屏较 V3.7.26 更轻。

## 测试方案

### Agent 已执行

- `vue-tsc --noEmit`：0 错误。
- 静态检查：高级字段仍绑定原 refs；空值语义未变；无 `transition: all`；无 emoji；`pointer: coarse` 下 summary min-height 44px。
- 未执行浏览器逐态动画回放（Not verified）。

### 待用户实机验证

1. 首屏只看到 URL + 样式 URL + 高级设置折叠入口。
2. 只填 URL 即可加载 XYZ/WMS/WMTS/MVT；展开高级设置后仍能覆盖参数。
3. 折叠/展开 hover、focus、active 状态无抖动。

## 变更文件清单

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`——表单折叠化与局部样式
- `README.md` / `Docs/Guide/CHANGELOG.md`——版本与概要同步
- 本日志

## 遗留与风险

1. 高级参数默认收起，特殊服务需用户主动展开；已通过标题文案提示。
2. 浏览器移动端 hit area 未实机测量；CSS 已在 `pointer: coarse` 下将 summary min-height 提升到 44px。
