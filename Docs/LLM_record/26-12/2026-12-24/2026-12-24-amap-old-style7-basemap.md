# 高德旧版电子底图（style=7）新增与推荐收录

## 背景与需求

用户提供高德旧版电子地图瓦片地址：

`https://webrd02.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x=43&y=24&z=6`

需求：
1. 加入底图目录，提供两个版本：原版（直连 GCJ-02）与 proxy 代理版（WGS-84 纠偏代理）。
2. 同时加入「常用推荐」（`category-recommended.ts`）。

## 现状核查

- `frontend/src/domains/common/basemap/definitions/category-electronic.ts` 中现有高德电子底图均为 `style=8`（新版），尚无 `style=7`（旧版）。
- 全局定义 `order` 当前最大值为 `307`，且 `validate.ts` 强制 `order` 唯一并连续覆盖 `1..N`。
- `frontend/src/domains/common/basemap/definitions/basemapPresets.ts` 强制新预设追加在末尾，以保持历史 URL 参数 `l` 的 1-based 编号不漂移。
- `frontend/src/domains/common/basemap/catalog/registry.ts` 中，`proxied` 标识由 `correction !== 'none' || proxy === 'proxy'` 自动派生；且 `resolveTileUrl.ts` 对 `correction: 'gcj2wgs'` 强制走 `/proxy/gcj2wgs/{rawUrl}` 代理通道。

## 设计方案

1. **图层定义**（`frontend/src/domains/common/basemap/definitions/category-electronic.ts`）：
   - `order: 308` / `id: 'vector_amap_old_style7_gcj'` / `name: '高德旧版电子(GCJ)'` / `coord: 'GCJ02'` / `method: 'xyz'`，直连（默认 `proxy: 'auto'`）。
   - `order: 309` / `id: 'vector_amap_old_style7_wgs'` / `name: '高德旧版电子(WGS代理)'` / `coord: 'WGS84'` / `method: 'xyz'` / `correction: 'gcj2wgs'`（走 VPS `/proxy/gcj2wgs/...` 代理并纠偏至 WGS-84，目录自动带 `proxy` 徽标）。
   - 两个条目均原样保留用户提供的 `webrd02.is.autonavi.com` 主机与 `lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}` 参数。

2. **预设注册**（`frontend/src/domains/common/basemap/definitions/basemapPresets.ts`）：
   - 追加在 `BASEMAP_PRESETS` 数组末尾：`vector_amap_old_style7_gcj_preset`、`vector_amap_old_style7_wgs_preset`，不改变既有预设的 `l` 编号。

3. **常用推荐**（`frontend/src/domains/common/basemap/definitions/category-recommended.ts`）：
   - 在 `vector_amap_wgs_preset` 后追加上述两个预设 ID。

## 验收标准

- `order` 覆盖 `1..309` 且无重复，`validateTileLayerDefinitions` 零错误。
- `frontend` 的 `typecheck`、`eslint` 与相关 `vitest` 单测通过。
- 仓库结构树 / 文档 / 配置等门禁脚本通过。
- 需人工在浏览器确认 2D/3D 实际瓦片加载效果、GCJ-02 与 WGS-84 代理版显示及推荐列表展示。

## 验证结果

### Automated Verified
- **仓库一致性门禁**（全部退出码 0）：
  - `CheckStructureTree.py --quiet`：前端 914/914、后端 147/147、TODO 46 漏索引 0
  - `CheckDocumentation.py --quiet`：通过
  - `CheckDomainDeps.py frontend/src`：TOTAL 0
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `CheckUiConventions.py`：通过（指标持平基线）
  - `CheckVersionConsistency.py`：OK（V3.7.46）
- **前端校验**（全部退出码 0）：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过
  - `npx eslint src/domains/common/basemap/definitions/category-electronic.ts src/domains/common/basemap/definitions/basemapPresets.ts src/domains/common/basemap/definitions/category-recommended.ts --max-warnings=0`：通过
  - `npx vitest run tests/basemap tests/url-state/hiddenBasemapUrlFallback.test.ts`：7 个测试文件、42 个用例全部通过

### Needs Real-Device / Manual Verification
- 在浏览器 2D（OpenLayers）与 3D（Cesium）视图中确认「常用推荐」与「电子底图」分类下均可见 `高德旧版电子(GCJ)` 与 `高德旧版电子(WGS代理)`（带 `proxy` 徽标），且瓦片加载正常。
- 确认 `高德旧版电子(WGS代理)` 通过 VPS `/proxy/gcj2wgs/...` 链路与 WGS-84 矢量/天地图底图对齐无偏移。
- 若实际需要的是「不纠偏、仅走 `/proxy/` 透传的 GCJ-02 代理版」，可后续再调整为 `proxy: 'proxy'` + `coord: 'GCJ02'`。
