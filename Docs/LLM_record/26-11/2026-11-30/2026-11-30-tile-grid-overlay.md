# 2026-11-30 瓦片网格实时可视化与图层面板文字悬停

- **日期与时间**：2026-11-30 15:52
- **任务等级**：L2（新增 OL 可视化模块 + UI 交互改造，按完整流程执行）

## 问题分析

**核心症状**：图层面板的「经纬线」按钮常驻显示文字，工具行空间紧张；缺少一个能直接观察当前视图标准 XYZ 瓦片切分、瓦片编号与每像素地面分辨率的诊断开关。

**根本原因**：
1. `.icon-toggle.text-toggle` 的 `<span>` 常态占位，与移动端紧凑工具行冲突。
2. 项目虽有 `@common/utils/viewScale/webMercator` 的分辨率公式，但没有把「当前 z 的瓦片网格 + z/x/y 编号 + 由实际瓦片像元数决定的 m/px」落到地图可视化层。
3. 瓦片存在 256/512 两种实际像元宽度（definition.tilePixelRatio / HiDPI `@2x`），仅凭 z 无法唯一确定 m/px，必须结合已加载瓦片图像尺寸判断。

**受影响模块**：
- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` / `.ts`（按钮与事件）
- `frontend/src/domains/ol/components/MapContainer.vue` / `.ts`（开关状态与接线）
- 新增 `frontend/src/domains/ol/composables/` 下瓦片网格计算与渲染模块
- 版本记录（README / CHANGELOG）与前端目录树

## 修改内容

1. 图层面板「经纬线」按钮文字改为悬停浮现，不再占用常态布局；触屏档保持隐藏（可用 aria-label）。
2. 新增「瓦片网格」图标按钮（Lucide `Grid2X2`），带 active 态、aria-pressed、hover 提示，位于经纬线按钮右侧。
3. 新增 `tileGridMath.ts`：纯函数计算当前 z 的 XYZ 瓦片索引范围、投影/地面分辨率、标签文本；复用 `webMercatorInitialResolution` 与 `webMercatorResolutionToGroundResolution`，零 OL 依赖。
4. 新增 `useMapTileGridOverlay.ts`：OL VectorLayer 实时绘制瓦片边界 + `z/x/y` + `m/px`，并挂载轻量 HUD 显示当前 z、实际像元宽度 P、投影与地面分辨率。
5. 像元宽度判定：`tileloadend` 读取真实 `naturalWidth`（或 canvas width）优先；未加载时回退 `source.getTilePixelRatio(devicePixelRatio) × 256`，再回退 256。多底图同时可见时取最上层有效值。
6. 事件采用 rAF 节流，监听 view center/resolution 变化；开关关闭即移除图层、HUD 与事件监听；地图实例重建（`onResetRuntimeState`）时强制关闭并复位开关，避免监听指向旧 map。

## 修改原因

- 用户需要直观检查瓦片切分与分辨率，尤其是 256/512 混合场景下的 m/px 差异。
- 文字悬停化是为工具行腾出空间，符合 V3.7.19 移动端紧凑化既定方向。

## 影响范围

前端 OL 地图容器与图层面板 UI；不改变底图请求逻辑、图层树/TOC 契约或后端。瓦片网格属于与经纬网同类的系统级调试覆盖层，不纳入 TOC 数据源注册（生命周期完全由开关控制、无用户数据语义）。

## 解决方案

**方案对比**：
- A. 直接改 `Graticule` 层：只能画经纬网，无法按 XYZ 瓦片矩阵切分，否决。
- B. 用 OL `TileGrid` + VectorLayer 自绘：可精确对齐 EPSG:3857 标准瓦片边界，标签与分辨率可随视图实时重算，选用。
- C. 服务端生成瓦片边界 GeoJSON：引入不必要网络依赖，否决。

**实施步骤**：日志先行 → 纯计算模块 → OL 渲染控制器 → UI 与容器接线 → 版本/结构树同步 → 门禁。

**数值口径**：投影分辨率 `r = 2πR / (P × 2^z)`；地面分辨率 `r × cos(φ)`（R=6378137，φ 取视图中心纬度）。网格边界恒按 256 逻辑像元的标准 XYZ 矩阵划分；P 只影响 m/px 数值，不改变瓦片地理范围。

## 性能指标

未实测（本次为可视化诊断层，渲染事件已做 rAF 节流；标签在瓦片屏幕宽度 < 80px 时自动省略以避免文字堆叠）。

## 测试方案

**Agent 已执行**：
- `npx tsc --noEmit`：首次发现 OL `Map` 类型与全局 `Map` 命名冲突、`getViewport()` 可空、`getSource()` 可空，共 10 处报错；已改为 `OlMap` 别名与可选链后复跑 **0 错误**。
- 改动文件 ESLint（6 个文件）：通过，无告警。
- `python Scripts/CheckStructureTree.py`：文档条目 774 / 磁盘文件 774，漏登记 0、幽灵条目 0。
- `python Scripts/CheckConfigRegistry.py`：7 项全绿（catalog 161 key，前端使用 VITE_ 12 个）。
- `python Scripts/CheckVueParadigm.py frontend/src`：范式化组件 73 个全部通过。
- `npm run build`：成功（32.20s）；仅有既存的 `INEFFECTIVE_DYNAMIC_IMPORT` 与 chunk 体积告警，非本次引入，构建未改动生成文件。

**待用户实机验证**：
1. 打开首页 OL 地图，点击新增的瓦片网格图标：出现网格线、每个瓦片的 `z/x/y` 与 m/px 文本，HUD 显示当前 P 值。
2. 连续缩放/平移：网格与标签实时跟随；缩放过快时无明显卡顿。
3. 切换 256 与 512 像元底图（或开关高清渲染后等待瓦片加载）：HUD 的 P 与 m/px 随之变化。
4. 触屏设备（pointer: coarse）确认新按钮可点且不会撑破工具行。

## 变更文件清单

- `frontend/src/domains/ol/composables/tileGridMath.ts`（新增）：瓦片索引与分辨率纯计算
- `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`（新增）：OL 网格图层、标签、HUD 与生命周期
- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`：按钮文字悬停 + 新按钮
- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`：新增 prop / emit / 图标注册
- `frontend/src/domains/ol/components/MapContainer.vue`：传 prop 与事件
- `frontend/src/domains/ol/components/MapContainer.ts`：状态、控制器接线与卸载清理
- `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/frontend-structure.md`：版本与目录树同步

## 遗留与风险

- 非 EPSG:3857 地图视图下网格按标准 XYZ 口径计算，可能与视图坐标不一致；当前项目默认 3857，未为该场景额外降级。
- 非标准瓦片服务（百度 BD-09、TMS Y 反转）的编号与标准 XYZ 不同，标签为「等价标准 XYZ 编号」，需用户知悉。
- 未实机浏览器验证，不声称视觉通过。
