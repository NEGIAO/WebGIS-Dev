# 新增高德 MVT 2D 矢量瓦片底图

- **日期**：2027-01-01
- **需求**：将以下高德 MVT 矢量瓦片主题全部加入「矢量瓦片」分类（其中「标准 2D」同时加入「推荐底图」）：
  - MVT 瓦片模板：`https://vpn.negiao.cn/amap-mvt/mvt/{z}/{x}/{y}.pbf`
  - 样式清单：2D（`/style-amap-2d.json`）+ 其余 12 个主题（`normal` / `whitesmoke` / `light` / `fresh` / `google` / `dark` / `grey` / `blue` / `darkblue` / `macaron` / `wine` / `graffiti`）。

## 方案设计

参照现有 `vector_tianditu_mvt_*` 主题族的注册方式，仅修改 3 个 SSOT 文件：

1. [`frontend/src/domains/common/basemap/definitions/category-vector.ts`](../../../../frontend/src/domains/common/basemap/definitions/category-vector.ts)
   - 末尾新增 `order: 310..322` 共 13 条定义，`catalogCategory: 'vector'`、`method: 'mvt'`、`engines: ['ol']`、`provider: 'AMAP'`、`coord: 'GCJ02'`。
2. [`frontend/src/domains/common/basemap/definitions/basemapPresets.ts`](../../../../frontend/src/domains/common/basemap/definitions/basemapPresets.ts)
   - 仅追加到 `ALL_BASEMAP_PRESETS` 末尾（避免历史分享链接的 URL `l` 编号漂移），新增 `vector_amap_mvt_2d_preset` 及 12 个主题预设。
3. [`frontend/src/domains/common/basemap/definitions/category-recommended.ts`](../../../../frontend/src/domains/common/basemap/definitions/category-recommended.ts)
   - 在推荐列表中 `vector_tianditu_mvt_amap_preset` 后新增 `vector_amap_mvt_2d_preset`。

## 验收标准

- 「矢量瓦片」分类下出现「高德矢量(MVT·2D)」（仅 OL 支持，Cesium 侧按 `serviceType === 'mvt'` 自动禁用并标注仅二维）。
- 「推荐底图」分类下出现「高德MVT(2D)」。
- 类型检查、ESLint、单元测试与仓库门禁通过。

## 验证结果

- **Automated Verified**:
  - `cd frontend && npm run typecheck`（`vue-tsc --noEmit`）通过（修正 `provider` 从 `'Amap'` 为 `'AMAP'` 后）。
  - `cd frontend && npx eslint src/domains/common/basemap/definitions/category-vector.ts src/domains/common/basemap/definitions/basemapPresets.ts src/domains/common/basemap/definitions/category-recommended.ts --max-warnings=0` 通过。
- **Needs Real-Device / Manual Verification**:
  - 启动前端并在二维（OpenLayers）视图的「推荐底图」与「矢量瓦片」分类中确认「高德MVT(2D)」/「高德矢量(MVT·2D)」加载与渲染正常。
  - 在三维（Cesium）视图中确认该 MVT 条目被禁用并提示仅二维支持。
