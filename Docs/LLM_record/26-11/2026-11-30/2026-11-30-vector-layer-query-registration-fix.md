# 2026-11-30 普通矢量图层查询源注册补漏

- **日期与时间**：2026-11-30 17:53
- **任务等级**：L2（V3.7.30 回归修复的真正根因补丁）

## 问题分析

**核心症状**：共享资源加载的矢量图层点击后无查询面板、无属性。

**根本原因**：用户矢量图层有两条建档路径：
1. `addManagedLayerRecord`：栅格/路线使用，V3.7.28 在此注册了查询源；
2. `createManagedVectorLayer`：共享资源/上传/绘制的**普通矢量图层**使用，直接 `userDataLayers.push(...)`，**从未注册查询源**。

因此 V3.7.30 补的 TOC 点击与矢量瓦片注册都没有覆盖用户实际点击的普通矢量图层，`matchQuerySource` 返回 null，面板不弹。

## 修改内容

1. 在 `useManagedLayerRegistry.ts` 导出 `registerManagedVectorQuerySource`，统一注册矢量查询源：matcher 支持 nodeId / 图层实例 / 标注层实例 / managedLayerId / source 一致五种命中。
2. `createManagedVectorLayer` 建档后调用该注册函数，覆盖共享资源、手动上传、绘制的普通矢量图层。
3. 顺带修复工作区中 `useMapTileGridOverlay.ts` 的 `getProjection` 错误导入（OL 实际导出为 `get as getProjection`），否则 tsc 无法通过。

## 修改原因

- 用户明确指出前次修复无效；逐路径审计发现普通矢量图层建档绕过了已加注册的函数。

## 影响范围

共享资源/上传/绘制矢量图层点查；栅格、路线、矢量瓦片、TOC 点击链路不变；后端零改动。

## 解决方案

**两条建档路径共用同一注册函数**，避免再次漏注册；matcher 覆盖主图层与标注图层，防止同 source 不同实例漏配。

## 性能指标

未实测。建档期多一次注册；点击期 matcher 增加几次引用比较。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 0 错误（含修复 concurrent `getProjection` 导入错误）；改动文件 ESLint 通过；结构树 775/775、配置登记 7 项全绿、Vue 范式 73 组件全通过、领域依赖四项全 0；`npm run build` 成功（31.49s）。

**待用户实机验证**：
1. 共享资源加载矢量图层 → 点击 TOC 节点：面板显示图层信息；
2. 点击该图层地图要素：面板显示要素属性；
3. 绘制新图形后点击：面板显示要素属性；
4. 矢量瓦片与栅格查询不受影响。

## 变更文件清单

- `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts`
- `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts`
- `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`（导入修复）
- `README.md` / `CHANGELOG.md` / 本日志

## 遗留与风险

- 工作区存在非本次会话产生的并发改动（查询源运行时状态等），本次已兼容并通过门禁；
- 未实机验证，不声称交互通过。
