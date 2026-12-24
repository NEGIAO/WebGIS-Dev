# `custom_China_Blender` 底图 ArcGIS Token 迁移至 L2 动态配置

- **日期与时间**：2026-12-24 09:42
- **任务等级**：L2（前后端协同配置池化，复用既有 `api_keys` + `/api/runtime-config/map-tokens` 模式）

---

## 一、问题分析

- **核心症状**：`frontend/src/domains/common/basemap/definitions/category-terrain.ts` 中 `custom_China_Blender`（河南大学 ArcGIS Enterprise WMTS 服务 `webgis.henu.edu.cn/server/rest/services/Hosted/China_Blender/MapServer/WMTS/...`）硬编码了 `?token=...` 长串。该 token 已改为动态签发且会过期失效，继续写死在源码中既暴露凭据，又会导致每次 token 轮换都需要修改代码并重新构建发布。
- **根本原因**：该动态 token 属于常变运营凭据，未接入仓库既有的 L2 地图 Token 池链路（`api_keys` 表 + `GET /api/runtime-config/map-tokens` + `runtimeMapTokens.ts` + 管理员面板 `ApiKeysManagementPanel`）。
- **受影响模块**：
  - 后端密钥管理与运行时下发：`backend/api/api_keys_management.py`、`deploy/.env.example`
  - 前端运行时 token 池：`frontend/src/domains/common/services/runtimeMapTokens.ts`
  - 底图定义与 URL 解析（SSOT）：`frontend/src/domains/common/basemap/definitions/{types,resolveTileUrl,validate,index,category-terrain}.ts`、`catalogProjection.ts`
  - OL 2D / 下载 / 坐标配准：`basemapResolver.ts`、`useRuntimeMapTokenPool.ts`、`useMapBasemapPipeline.ts`、`MapContainer.ts`、`MapDownloader.ts`、`GeorefStudio.ts`
  - Cesium 3D：`basemapProviderFactory.ts`、`imageryProviderBuilders.ts`、`useCesiumLayers.ts`、`CesiumContainer.ts`、`useCesiumBootstrap.ts`
  - 管理员面板与 i18n：`ApiKeysManagementPanel.{ts,vue}`、`locales/{zh-CN,en-US}/admin.ts`

## 二、方案对比与选型

| 方案 | 结论 |
|---|---|
| A. 复用既有 L2 地图 Token 池，新增 `henu_arcgis_token`（与 `ovital_tdtkey` / `tianditu_tk` 同构） | ✅ 选定：支持主/备池轮换、管理面板增删查改、即时清缓存、OL/Cesium 自动容灾切换，零新概念 |
| B. 在 `system_config` 表单独存字段并新增接口 | ❌ 重复造轮子，失去备用池、状态展示、复制/显隐、删除及容灾轮换能力 |
| C. 保留源码旧 token 作为 fallback | ❌ 违背「token 不能写死」要求，且容易掩盖未配置状态 |

## 三、设计要点

1. **键名**：后端与数据库 `key_name` 使用 `henu_arcgis_token`（覆盖 `webgis.henu.edu.cn` ArcGIS 服务，不局限于单一图层名）；前端缓存字段为 `henuArcgisToken` / `henuArcgisTokens`；定义层占位符为 `{henuArcgisToken}`。
2. **绝不硬编码**：源码、测试、日志中均不写入任何真实 token 值；旧 `category-terrain.ts` 中硬编码的 `token=...` 彻底删除并替换为 `token={henuArcgisToken}`，同时声明 `needsContext: ['henuArcgisToken']`。
3. **空 token 行为**：`resolveContextPlaceholders` 将缺失的 `{henuArcgisToken}` 替换为空串（得到 `?token=`）；`basemapTemplate.ts` 既有正则已将空 `token=` 判定为不可下载，下载器与坐标配准会自动排除；地图加载侧与其他 token 图层行为一致，由管理员在「设置 → API 密钥管理」配置后刷新页面立即生效。
4. **向后兼容**：`createLayerConfigs` 将 `henuArcgisToken` 作为第 4 个可选参数追加，`TileLayerContext` 与 `CesiumProviderContext` 上的 `henuArcgisToken` 设为可选字段，`createRuntimeMapTokenPool` / `createImageryProviderBuilderSuite` 亦采用可选 getter，避免破坏既有调用点与测试替身。
5. **容灾轮换**：`resolveRuntimeTokenPoolKey('custom_China_Blender')` 返回 `'henu_arcgis_token'`，OL `retryRuntimeTokenLayersWithNextToken` 与 Cesium `useCesiumBootstrap` 均可按需自动切换备用 token。

## 四、验收标准

1. 全仓检索不再存在 `China_Blender` 硬编码 token（源码中改为 `?token={henuArcgisToken}`，且无本次用户提供的动态 token 泄露）。
2. 后端 `ALLOWED_API_KEYS`、`FRONTEND_RUNTIME_KEYS` 及 `GET /api/runtime-config/map-tokens` 包含 `henu_arcgis_token`（主值、`token_pools`、`is_set`）。
3. 前端 `runtimeMapTokens.ts` 支持 `henu_arcgis_token` 归一化、备用池轮换与缓存清理。
4. `resolveTileUrl`、`resolveRuntimeTokenPoolKey`、`validateTileLayerDefinitions`、`basemapTemplate.extractTileTemplate` 均正确处理 `{henuArcgisToken}`。
5. 管理面板显示「河南大学 ArcGIS Token」卡片（中英文），支持主/备 key 增删改查及保存后失效运行时缓存。
6. 相关门禁脚本、前端 `typecheck` / `eslint` / `vitest`、后端 `pytest` 全部通过。

---

## 五、变更文件清单

- 后端与配置登记：`backend/api/api_keys_management.py`、`deploy/.env.example`、`Docs/Guide/backend-structure.md`
- 运行时 Token 池：`frontend/src/domains/common/services/runtimeMapTokens.ts`
- 底图定义与 URL 解析：`frontend/src/domains/common/basemap/definitions/{types,resolveTileUrl,validate,index,category-terrain}.ts`、`frontend/src/domains/common/basemap/catalogProjection.ts`
- OL / 下载 / 坐标配准：`frontend/src/domains/ol/basemap/constants/basemapResolver.ts`、`frontend/src/domains/ol/composables/{useRuntimeMapTokenPool,useMapBasemapPipeline}.ts`、`frontend/src/domains/ol/components/{MapContainer,MapDownloader}.ts`、`frontend/src/domains/common/data-import/components/GeorefStudio.ts`
- Cesium：`frontend/src/domains/cesium/constants/basemapProviderFactory.ts`、`frontend/src/domains/cesium/composables/layers/{imageryProviderBuilders,useCesiumLayers}.ts`、`frontend/src/domains/cesium/components/CesiumContainer.ts`、`frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`
- 管理面板与 i18n：`frontend/src/domains/common/user/components/ApiKeysManagementPanel.{ts,vue}`、`frontend/src/locales/{zh-CN,en-US}/admin.ts`
- 回归测试：`frontend/tests/basemap/henuArcgisToken.test.ts`、`backend/tests/test_henu_arcgis_token.py`

---

## 六、验证结果

### Automated Verified
- `python Scripts/CheckStructureTree.py --quiet`：✅ exit 0（文档条目 920 · 磁盘文件 920 · 漏登记 0 · 幽灵条目 0）
- `python Scripts/CheckDocumentation.py --quiet`：✅ exit 0（补齐 `backend-structure.md` 中 `test_henu_arcgis_token.py` 登记后，文档 146 · 磁盘 146 · 漏登记 0 · 幽灵条目 0）
- `python Scripts/CheckConfigRegistry.py -q`：✅ exit 0
- `python Scripts/CheckDomainDeps.py frontend/src`：✅ exit 0（TOTAL: 0）
- `python Scripts/CheckVueParadigm.py frontend/src`：✅ exit 0（89 个范式化组件全部通过）
- `python Scripts/CheckUiConventions.py`：✅ exit 0（指标全部持平基线）
- `python Scripts/CheckVersionConsistency.py`：✅ exit 0
- `frontend`: `npm run typecheck` ✅ exit 0；`npx eslint src --max-warnings=0` ✅ exit 0；`npx vitest run` ✅ exit 0（142 个测试文件 / 993 条用例通过）
- `backend`: `uv run pytest -q` ✅ exit 0（611 passed, 7 warnings, 24 subtests passed）
- 凭据清理复核：`git grep` 旧硬编码 token 与用户本次提供的动态 token 均返回 1（零匹配）。

### Needs Real-Device / Manual Verification
1. 管理员登录 → 设置 → API 密钥管理 → 在「河南大学 ArcGIS Token」卡片填入最新动态 token 并保存，刷新页面后确认 2D / 3D 的 `China Blender` 底图可正常出图。
2. 如配置备用 token，确认主 token 失效后 OL 2D 与 Cesium 3D 启动重试可切换备用项。
3. 未配置 token 时，下载面板与坐标配准预设列表中自动排除空 `token=` 的 `China Blender` 源。

