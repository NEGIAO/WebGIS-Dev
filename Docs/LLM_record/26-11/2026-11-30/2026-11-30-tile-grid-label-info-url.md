# 2026-11-30 瓦片网格标签接入信息查询面板与瓦片 URL

- **日期与时间**：2026-11-30 16:52
- **任务等级**：L2（既有 L2 功能扩展，追加独立版本）

## 问题分析

**核心症状**：点击瓦片网格标签会弹出 HomeView 的属性查询面板（`query-panel-fade`），但面板只显示空属性或无关字段；用户希望在面板里看到该瓦片的编号、分辨率，并有一个可直接打开瓦片图片的 URL 链接。

**根本原因**：
1. 网格标签要素没有携带任何业务属性，`forEachFeatureAtPixel` 命中后 emit 的 `feature-selected` 载荷为空；
2. 查询面板 `.eco-val` 只渲染纯文本，不具备 URL 链接能力；
3. 网格虚线与角标也会被命中，可能抢占标签的查询结果。

**受影响模块**：`useMapTileGridOverlay.ts`、`useMapEventHandlers.ts`、`HomeView.vue`，以及版本记录。

## 修改内容

1. 标签要素写入属性：`瓦片编号`、`实际层级`、`瓦片像元`、`地面分辨率`、`瓦片地址`（实际请求 URL）。URL 通过 `source.getTileUrlFunction()([z,x,y,dpr], dpr, 'EPSG:3857')` 取得，反映真实请求（含代理/纠偏地址）。
2. 网格虚线与 L 形角标标记 `tileGridDebugOnly`，不参与点选查询。
3. `useMapEventHandlers`：命中集合中优先取 `tileGridInfo` 标签；emit 前剥离内部标记字段。
4. `HomeView.vue` 查询面板：值以 `http://` / `https://` 开头时渲染为 `<a target="_blank" rel="noopener noreferrer">`，补链接样式。

## 修改原因

- 用户要把瓦片标签变成可操作的信息入口，直接跳转查看瓦片资源；复用现有查询面板，避免新增第二套弹窗。

## 影响范围

OL 瓦片网格覆盖层、地图点选查询链路、HomeView 查询面板渲染；底图请求与后端零改动。

## 解决方案

**URL 口径**：优先取 source 的实际 `tileUrlFunction` 返回值，因此代理地址、纠偏代理、@2x 模板都能如实反映；若取不到则留空并在面板中显示「—」，不编造标准模板地址。

**命中优先级**：`forEachFeatureAtPixel` 收集全部命中后，先找带 `tileGridInfo` 的标签要素，再回退普通要素，避免细线抢占。

## 性能指标

不适用（属性写入与一次 URL 函数调用，每瓦片两次标签要素）。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 首轮发现 `hits` 隐式 any[]（因新增 `.find` 早于类型推断），补显式类型后 0 错误；改动文件 ESLint 通过；结构树 774/774、配置登记 7 项全绿、Vue 范式 73 个组件全通过；`npm run build` 成功（26.68s）。

**待用户实机验证**：
1. 开启网格后点击瓦片标签：面板显示编号、层级、像元、分辨率、瓦片地址；
2. 点击「瓦片地址」在新标签页打开真实瓦片图片；
3. 点击网格线或角标不再弹出空面板；
4. 普通矢量要素点选行为不受影响。

## 变更文件清单

- `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`：标签属性、URL 解析、调试标记
- `frontend/src/domains/ol/composables/useMapEventHandlers.ts`：命中优先级与内部字段剥离
- `frontend/src/app/HomeView.vue`：查询面板 URL 链接渲染与样式
- `README.md` / `Docs/Guide/CHANGELOG.md`：版本与摘要
- 本日志：新增

## 遗留与风险

- 瓦片服务若要求鉴权 header，浏览器直接打开 URL 可能 403；链接仅反映真实请求地址，不携带 header；
- 未实机验证，不声称视觉通过。
