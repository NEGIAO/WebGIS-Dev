# 2026-11-28 低频入口瘦身与精选条目对齐修复

- **日期与时间**：2026-11-28 18:44 – 18:50（CST）
- **任务等级**：L2（UI 修正）
- **本次版本**：V3.7.30
- **任务来源**：用户（1）高级参数入口仍然太大，功能不常用；（2）精选底图内部条目被单独居中，要求恢复左对齐。

## 问题分析（修改后补记）

1. 低频入口不应占用与普通输入同等高度；V3.7.29 的 40px 高度 + 徽标仍太重。
2. 精选条目在 V3.7.26 新增服务类型徽标时复用了 `entry-coord-tag`，该 class 带 `margin-left:auto`，把服务类型推到右侧、名称夹在中间，造成「只有精选居中」的视觉错觉；其他分类没有这个徽标，因此正常左对齐。

## 修改内容

1. `<summary>` 去掉「仅特殊服务」徽标，说明移到 `title` 属性；高度 40→30px（触屏 44→36px），字体 12/600→11/500，箭头容器 24→20px，图标 14→12，圆点 6→5px，外圆角 12→9 / 内 8→6。
2. 服务类型徽标改用独立 `.entry-service-tag`，不再带 `margin-left:auto`；`.entry-coord-tag` 保持右对齐坐标徽标语义。移动端两枚徽标同步放大。
3. 运行逻辑、载荷、OGC 能力零变化。

## 修改原因

低频入口应更小更安静；精选条目与其他分类必须使用同一套左对齐流式布局。

## 影响范围

仅 `LayerControlPanel.vue` 模板与 scoped CSS。

## 解决方案

用尺寸收敛与 class 职责拆分解决问题，不引入新组件或状态。

## 性能指标

未实测；仅静态样式变更。

## 测试方案

### Agent 已执行

- `vue-tsc --noEmit`：0 错误。
- 静态核查：`ogc-advanced-tag` 引用已清零；`.entry-service-tag` 无 `margin-left:auto`；`.entry-coord-tag` 仍保留右对齐。
- 构建产物 `dist-preview3/`（含瘦身样式）构建成功；精选对齐修复在构建后未再次截图（Not verified）。

### 待用户实机验证

1. 高级参数入口是否足够小且仍可点击。
2. 精选底图条目名称是否与其它分类一样左对齐。

## 变更文件清单

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`
- `README.md` / `Docs/Guide/CHANGELOG.md`
- 本日志

## 遗留与风险

1. 触屏命中区从 44px 降到 36px，是用户明确要求更小后的权衡。
2. 临时构建目录 `dist-preview/`、`dist-preview2/`、`dist-preview3/` 不应提交。
