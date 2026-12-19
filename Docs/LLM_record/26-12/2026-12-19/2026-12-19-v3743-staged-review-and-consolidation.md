# 2026-12-19 V3.7.43 暂存区 Code Review、缺陷修复与版本统一

> 日期与时间：2026-12-19  
> 任务等级：L2 常规（目标版本：`V3.7.43`）  
> 依据：用户按 [`Docs/Force_command.md`](../../../Force_command.md) 要求——审查暂存区代码、修复潜在 Bug、同步文档与文件树，并把暂存区多次不规范的提交信息整合为唯一版本 **V3.7.43**；用户明确禁止任何 Git 写命令（不 commit / 不 add / 不改暂存区），由用户自行提交。  
> 审查范围：`git diff --cached`（HEAD=`d0a4fedc6` V3.7.42 之后的暂存批次，74 文件，+3754/−412，覆盖落地页版本徽章与多坐标系功能卡、英文 i18n 补全 / 游客偏好 403 / 切 3D 相机贴脸修复、V3.7.42 批次全面评审修复）。

## 1. 任务目标与验收标准

### 1.1 目标

1. 对暂存区全部改动做代码级 review（后端 CRS 安全护栏、Cesium 域、导入管线与 CRS 引擎、i18n 与错误本地化、游客偏好、2D↔3D 镜像取景、文档）。
2. 修复确认的真实缺陷，补齐回归测试；不引入新功能、不触碰平台红线、不改后端权限语义。
3. 将暂存批次统一归并为唯一正式版本 **V3.7.43**：根 `README.md` 三处（简介行 / 版本表首行 / 页脚，版本表保持恒定 3 行）、`Docs/Guide/CHANGELOG.md` 顶部新增 `### V3.7.43` 并恢复 `V3.7.42` 历史条目原貌、结构树文档与日志同步。
4. 输出可直接使用的 V3.7.43 Commit Message（summary + 编号条目）。

### 1.2 验收标准

- 暂存区确认缺陷全部修复（见 §3 清单），新增/更新单测覆盖每个修复点。
- 仓库门禁全绿：`CheckStructureTree.py` / `CheckDocumentation.py` / `CheckConfigRegistry.py` / `CheckDomainDeps.py` / `CheckVueParadigm.py` / `CheckUiConventions.py` / `CheckVersionConsistency.py`（V3.7.43）。
- 前端 `npm run typecheck` / `npx eslint src --max-warnings=0` / `npx vitest run` / `npm run build` 通过（`tests/config/analyticsHashMode.test.ts` 为 HEAD 既有失败，见遗留）。
- 后端 `uv run pytest -q` 通过。
- 全程不执行任何 Git 写命令；暂存区/工作区由用户自行处理。

## 2. 现状/根因与影响模块分析

本批暂存改动整体方向正确、已有较多回归测试，但逐文件复核发现以下真实缺陷/风险：

| # | 级别 | 位置 | 根因与影响 |
| --- | --- | --- | --- |
| 1 | **P1** | `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts` `canSyncPreferencesRemotely()` | 后端 `_public_user_payload()` 对**所有**用户都返回 `guest_uid` 字段（普通账号为 `""`）。新函数用 `user?.guest_uid === undefined` 判游客，真实登录账号（`role=registered/admin`, `guest_uid=""`）被误判为游客 → 账号偏好**完全不再与远端同步**（load 不拉取、save 不回写），破坏「账号会话行为不变」验收标准。单测只用 `{ role: 'registered' }`（无 `guest_uid` 键）所以未暴露。 |
| 2 | P2 | `frontend/src/domains/common/user/services/auth.ts` `isGuestSession()` | 同一错误判据 `guest_uid !== undefined`：普通账号 `guest_uid=""` 也被判为游客（影响应急游客模式免校验与 `getGuestSessionMetadata`）。与 #1 一并收敛为「role 为 guest/visitor 或 guest_uid 非空」。 |
| 3 | P2 | `frontend/src/domains/common/data-import/crs/crs-engine.ts` `extractWktAuthorityCodeFromText()` | 扫描器在 depth=1 命中 `AUTHORITY`/`ID` 后跳过匹配文本（不含右括号），下一字符即 `]` 使 depth 归零提前结束；且未跳过引号字符串，WKT 名称/REMARK 内的 `ID["EPSG",...]` 文本可能被误识别。 |
| 4 | P2 | `frontend/src/domains/common/data-import/useGisLoader.ts` CSV/TXT 分支 | 歧义坐标（无带号平面坐标 / 带号前缀重叠区间）只推 warning 后按 EPSG:4326 静默落图；GeoJSON 与 SHP 已阻断，CSV/WKT 口径不一致会导致数据落到错误位置。 |
| 5 | P2 | `frontend/src/domains/common/data-import/decompressor.ts` `measureUploadPayload()` | ① 资源为 `{ name, content/file }` 包装对象时只读顶层 `size`（通常为 0），与同批小文件混合时会让兜底判定失效（`preMeasuredBytes > 0`）；② 顶层 `FileSystemEntry.file()` 失败未捕获会直接中断前置体积测量。 |
| 6 | P2 | `backend/core/crs_service.py` `reproject_geotiff_bytes()` | ① 内部掩膜映射目标数组用 `np.empty` 未初始化，源范围外像元可能被当作有效；② 整型栅格且 0 为合法值时（`candidate is None`）内部掩膜被静默丢弃（注释声称保留掩膜，实际未写回）。 |
| 7 | P3 | `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts` | `(tiff)?.close?.().catch?.(() => {})` 在 `close()` 返回非 Promise（geotiff 类型 `false \| Promise<void>`，自定义 source 可能返回 void）时属性访问链不稳健；改为 `try/catch`。 |
| 8 | P3 | `frontend/src/domains/common/data-import/crs/crsUtils.ts` / `crs-engine.ts` | 裸数字别名 `900913` / `102100` / `102113` 未归一到 `EPSG:3857`（仅 `EPSG:` 前缀写法归一）；`resolveCrsViaBackend` 的 `definitiveMiss` 显式初始化提升可读性。 |

### 已核实无误的关键点（不修改）

- 后端 P0 安全护栏：TIFF 魔数嗅探 + `open(driver="GTiff")` 双重拦截 VRT/WMS；`RasterioError` → 400 不回显内部路径；`Content-Length` 超限在 CORS 外层之前由中间件直接 413；信号量限并发 2；`TransformerGroup` Helmert 转 `+towgs84`（HK80 实测 <0.05 m，与 GDAL 一致）。
- 2D→3D 镜像：`resolveCesiumVerticalFov` 按视口长边 60° 推真实垂直视场角；`applyMirrorFootprintFloor` 1000 m 跨度下限 = 866.03 m；触发下限清空尺度校正目标；纯往返仍走 `olViewUsedForCesium` 原样还原；URL 显式相机与其它 `olZoomToCesiumHeight` 调用点不受影响。
- 英文 i18n：`layer.*` 58 个键与 `search.*` / `apiErrors.*` 中英键全部存在；`LocationSearch` own computed 字段规避了同名 prop 遮蔽；AI 欢迎语 `isWelcome` 标记随消息持久化（`sanitizeMessages` 保留整对象），8 条中英模板均命中特征短语；底图目录名称按用户裁决保持中文。
- 导入管线：`waitForInput({ display: 'overlay' })` 仅允许 `crs-confirm` / `large-file-confirm` 且拒绝后台任务；大文件高危只看最大单文件；`GlobalLoading` 卡片 Esc/焦点逻辑对两类卡片均通过 `{ action: 'cancel' }` 契约生效；`flyToBoundingSphere` 延迟到 `afterCommit`；全球范围矩形回退 `camera.flyTo({ destination })`；向下挤出按 min/max 采样。
- 错误本地化：拦截器 `silent` 透传、`detail_code` 8 码映射、`responseType: arraybuffer` 返回完整响应（`reprojectGeoTiffViaBackend` 读 `response.data` / `headers` 正确）；`Content-Type: null` 与既有 `api/georef.ts` 同模式。

## 3. 选定方案

1. 修复 #1/#2：`canSyncPreferencesRemotely` 改为 `role` 非 guest/visitor 且 `String(user?.guest_uid ?? '').trim() === ''`；`isGuestSession` 同步为 role guest/visitor 或 `guest_uid` 去空白后非空。单测补 `{ role:'registered', guest_uid:'' }`、`{ role:'admin', guest_uid:'' }`、`guest_uid:null` 用例；新增 `guestSessionDetection.test.ts`。
2. 修复 #3：WKT 顶层扫描器加入引号状态机，命中直接子项后继续正常扫描（由括号深度自然越过节点），不再手工跳过匹配串；补「名称/REMARK 引号内伪 ID 不误判」回归。
3. 修复 #4：CSV/TXT 歧义分支改为抛出 `createUnsupportedProjectedCrsError`（与 GeoJSON/SHP 一致，提示手动指定源坐标系）；补 dispatch 级回归测试。
4. 修复 #5：`measureUploadPayload` 对包装对象递归 `file` / `content`；`measureEntrySize` 对单文件 `entry.file()` 失败按 `onError` 上报并继续，不中断整体测量；补单测。
5. 修复 #6：`warped_validity` 改 `np.zeros`；`candidate is None` 时仍把 warped 掩膜经 `dst.write_mask()` 写回输出 GeoTIFF；扩展后端单测断言掩膜保留。
6. 修复 #7/#8：`geotiffLoader` 旧句柄关闭改 `try/catch`；`normalizeProjectionCode` / `normalizeCrs` 增加裸数字 900913/102100/102113 → EPSG:3857 归一；`definitiveMiss = false` 初始化。
7. 版本与文档：新增本日志；更新 README 三处 + 版本表（新增 V3.7.43 行、恢复 V3.7.42 行、删最旧 V3.7.40 行）；CHANGELOG 顶部新增 `### V3.7.43 (2026-12-19)`，将暂存批次中误挂在 V3.7.42 下的落地页/i18n/游客/3D 镜像/评审修复条目迁入 V3.7.43 并恢复 V3.7.42 历史条目；两份过程日志加 V3.7.43 版本归并说明；结构树/项目树同步新增测试与日志登记。

## 4. 改动文件清单

### 4.1 本轮复审修复（V3.7.43）

| 文件 | 改动 |
| --- | --- |
| `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts` | `canSyncPreferencesRemotely()` 改为按 `role`（排除 guest/visitor）与**去空白后为空**的 `guest_uid` 判定；修复真实账号 payload `guest_uid: ""` 被误判游客导致账号偏好完全停止远端同步 |
| `frontend/src/domains/common/user/services/auth.ts` | `isGuestSession()` 同步改为 role guest/visitor 或 `guest_uid` 非空，普通账号空串不再被误判游客 |
| `frontend/src/domains/common/data-import/crs/crs-engine.ts` | `extractWktAuthorityCodeFromText()` 增加引号状态机、不再跳过匹配串（由括号深度自然越过节点），引号内伪 `ID["EPSG",...]` 不误判；`normalizeCrs()` 裸数字 `900913/102100/102113` → `EPSG:3857` |
| `frontend/src/domains/common/data-import/crs/crsUtils.ts` | `normalizeProjectionCode()` 裸数字 `900913/102100/102113` → `EPSG:3857`；`definitiveMiss` 初始化与注释同步 |
| `frontend/src/domains/common/data-import/useGisLoader.ts` | CSV/TXT 歧义平面坐标改为抛出 `createUnsupportedProjectedCrsError`（与 GeoJSON/SHP 一致阻断并提示手动指定）；`recordPreparationError` 优先保留详细 `error.message`，不再被通用 `userMessage` 覆盖 |
| `frontend/src/domains/common/data-import/decompressor.ts` | `measureUploadPayload()` 对 `{ name, content/file }` 包装对象递归测量；`measureEntrySize()` 单文件 `entry.file()` 失败按 `onError` 上报并继续，不中断整体测量 |
| `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts` | 旧 GeoTIFF 句柄关闭改 `try/catch`，兼容 `close()` 返回 `false` / 无返回 / 抛错 |
| `backend/core/crs_service.py` | `warped_validity` 由 `np.empty` 改 `np.zeros`（范围外像元确定无效）；整型且 0 为真实值时经 `dst.write_mask()` 保留内部掩膜；`dst_band` 掩膜回填增加 `dst_nodata is not None` 守卫 |
| `frontend/tests/auth/preferencesGuestLocalOnly.test.ts` | 账号用例改用真实 payload（`guest_uid: ''`），并补 `guest_uid: '' / null / admin` 判定用例 |
| `frontend/tests/auth/guestSessionDetection.test.ts`（新） | `isGuestSession` / `getGuestSessionMetadata` 对真实账号空 `guest_uid`、游客、旧 visitor、空用户判定回归 |
| `frontend/tests/crs/crsEngineReviewFixes.test.ts` | 新增引号内伪 ID 忽略、裸数字别名归一与 `resolveDatasetProjection` 归一键断言 |
| `frontend/tests/data-import/tabularCrsHeader.test.ts` | 新增歧义平面 CSV 在 `useGisLoader.dispatch` 中阻断并保留提示的回归 |
| `frontend/tests/data-import/largeFileConfirm.test.ts` | 新增 `{ name, content/file }` 包装对象测量与 `entry.file()` 失败容错用例 |
| `backend/tests/test_crs_service.py` | 内部掩膜「0 为真实值」用例追加输出 `read_masks` 断言（掩膜区域 0、有效区域 255） |
| `frontend/src/domains/common/data-import/progressFormat.ts` / `rasterPreview.ts` 等 | **导入进度统一文件大小单位**：`formatImportProgress` 仅对 `unit: 'bytes'` 输出 `B/KB/MB/GB`，非字节单位不再渲染裸数字；栅格预览/范围采样、矢量要素转换、数据集批量解析、3D Tiles 解压等阶段全部改为按输入文件字节上报（`geotiffLoader` / `rasterNoData` / `rasterLayerFactory` / `useGisLoader` / `cooperativeGeoJson` / `useCesiumDataImport` / `tilesetLoader` / OL 非地理参考路径）；`importActivity.test.ts`、`largeImportResources.test.ts`、`largeImportWork.test.ts`、`crossEngineImportMenu.test.ts` 补回归；同时修复 `vectorImportPipeline` CSV/WKT 歧义坐标仍只告警的遗留项（与 GeoJSON/SHP/useGisLoader 一致阻断） |
| `frontend/src/domains/common/data-import/crs/crsConfirm.ts` / `geotiffLoader.ts` | `confirmNonNativeCrs` 新增 `forceConfirm`；3D GeoTIFF 后端重投影前始终在 `GlobalLoading` 遮罩确认一次（含手动指定源坐标系），`multiCrsImport.test.ts` 补回归 |

### 4.2 暂存批次内其它改动（一并归入 V3.7.43）

- 落地页：`LandingView.ts/.vue`、`useLandingGithubAndVersion.ts`（`remoteVersion` / 只读 `urlVersion` 拆分）、`locales/core/*`、`tests/ui/landingVersionSourceOrder.test.ts`、`tests/config/appVersion.test.ts`。
- 英文 i18n 与错误本地化：`api/backend/client.ts`、`httpStatusMap.ts`、`blobError.ts`、`authEndpoints.ts`、`locales/*`、`LocationSearch.*`、`LayerControlPanel.*`、`LayerPropertiesDialog.*`、`kmlTextHelpers.ts`、`chat/*`、`shell/GlobalLoading.*`、`crsConfirm.ts`、`crsPresets.ts`、`useLocale.ts`。
- 游客偏好 / 3D 镜像取景：`useUserPreferencesStore.ts`、`viewScale/mirrorFraming.ts`、`viewScale/index.ts`、`useHomeEngineSwitch.ts`、`tests/map-view/viewScaleMirrorFraming.test.ts`、`tests/url-state/homeEngineSwitch.test.ts`、`tests/url-state/homeEngineSession.test.ts`。
- 评审 / 补审修复：`backend/api/crs.py`、`backend/core/crs_service.py`、`backend/api/external_proxy.py`、`backend/app.py`、`backend/tests/test_crs_service.py`、`backend/tests/test_crs_endpoints.py`；`geoTiffUtils.ts`、`blenderFrameCamera.ts`、`cesiumImportResources.ts`、`imageryProviderBuilders.ts`、`layerUtils.ts`、`useCesiumLayers.ts`；`crs-engine.ts`、`crsConfirm.ts`、`crsPresets.ts`、`crsUtils.ts`、`decompressor.ts`、`largeFileConfirm.ts`、`shpParser.ts`、`tabularParser.ts`、`pipeline/service.ts`、`useGisLoader.ts`；`layer-tree/*`、`map-view/coordinateInputHandler.ts`、`portrayal/symbolForge.ts`、`ui/AccordionCard.vue`、`ui/ThemedSelect.vue`、`ol/data-import/*`、`AttributeTable.*`、`TOCPanel.vue`、`TOCStyleTab.ts`、`ChatInputBar.vue`、`ChatMessageList.vue`。
- 测试：`tests/auth/*`、`tests/cesium/*`、`tests/crs/*`、`tests/data-import/*`、`tests/layer-tree/coordinatePasteParsing.test.ts`、`tests/map-view/viewScaleMirrorFraming.test.ts`、`tests/ol/*`、`tests/ui/*`、`tests/url-state/*`。

### 4.3 文档与版本

- `README.md`：简介行 / 版本表首行（新增 V3.7.43 行、恢复 V3.7.42 历史行、删除最旧 V3.7.40 行保持恒定 3 行）/ 页脚统一为 **V3.7.43**。
- `Docs/Guide/CHANGELOG.md`：顶部新增 `### V3.7.43 (2026-12-19)` 条目并归并暂存批次全部说明与复审修复；`V3.7.42` 条目恢复历史原貌。
- `Docs/Guide/frontend-structure.md`：V3.7.43 回归段落与新增测试清单。
- `Docs/Guide/project-structure.md`：补登 `2026-12-19/` 日志目录（7 篇日志）。
- `Docs/LLM_record/26-12/2026-12-19/2026-12-19-en-i18n-guest-403-3d-mirror-framing-and-v3742-review.md`、`2026-12-19-landing-hero-version-and-multi-crs-feature.md`：顶部增加 V3.7.43 版本归并说明；旧日志遗留项标注 CSV/WKT 歧义已修复。
- 暂存批次源码 / 测试注释中的 `V3.7.42` 批次标注统一改为 `V3.7.43`。

### 4.4 暂存区二次补审修复

| 文件 | 改动 |
| --- | --- |
| `backend/api/crs.py` | 两处 `HTTP_413_REQUEST_ENTITY_TOO_LARGE` 替换为 `HTTP_413_CONTENT_TOO_LARGE`（消除 Starlette 弃用告警）；修正 `RasterioError` 错别字（`"已完成重投影计算失败"` → `"或重投影计算失败"`）；未预期 `500` 响应脱敏为 `"GeoTIFF 重投影失败，请稍后重试"`（明细仍走 `logger.exception`） |
| `frontend/src/domains/common/shell/GlobalLoading.ts` | `watch(this.pendingPromptCount, ...)` 增加 `{ immediate: true }`，挂载时若已存在待确认卡片仍可立即绑定 Esc 与聚焦主按钮 |
| `frontend/src/domains/common/data-import/decompressor.ts` | `measureUploadPayload()` 对 `{ name, file/content, size: 0 }` 包装对象不再短路返回 `0`，而是下钻测量内部载荷 |
| `frontend/src/domains/common/data-import/useGisLoader.ts` | `measureUploadPayload()` 透传 `onError: recordPreparationError`，并在 `recordPreparationError` 内按 `entryName::message` 去重，避免前置读取报错被静默吞掉或重复记录 |

二次补审修复后复验：`backend && uv run pytest -q` → **532 passed, 7 warnings, 24 subtests passed**（原 2 条 413 弃用告警已消除）；`frontend && npm run typecheck` → exit 0；`npx eslint src --max-warnings=0` → exit 0；`npx vitest run tests/data-import/largeFileConfirm.test.ts tests/ol/largeFileConfirmDispatch.test.ts` → **2 files / 10 passed**。

## 5. 实测验证结果

> 按用户要求本轮不做浏览器实测；以下为最终编辑后实际执行的静态校验、单测、构建与门禁结果。

### Automated Verified

- `cd frontend && npm run typecheck` → exit 0。
- `cd frontend && npx eslint src --max-warnings=0` → exit 0。
- `cd frontend && npx vitest run` → 137 文件 / **972 用例：971 通过，1 失败**；唯一失败为 HEAD 既有 `tests/config/analyticsHashMode.test.ts`（`public/min-enhanced.js` `hashMode: true` 与注释/测试冲突，本次未触碰）。新增/扩充用例全部通过：
  - `tests/auth/preferencesGuestLocalOnly.test.ts`（6）、`tests/auth/guestSessionDetection.test.ts`（2）、`tests/auth/clientErrorLocalization.test.ts`（5）、`tests/auth/preferencesRace.test.ts`（2）；
  - `tests/crs/crsEngineReviewFixes.test.ts`（10）、`tests/crs/shpPrjWktFallback.test.ts`、`tests/crs/multiCrsImport.test.ts`；
  - `tests/data-import/tabularCrsHeader.test.ts`（3，含歧义 CSV 阻断）、`tests/data-import/largeFileConfirm.test.ts`（7，含包装对象与坏条目容错）、`tests/data-import/inputDisplayGuard.test.ts`、`tests/data-import/importPipeline` 相关；
  - `tests/map-view/viewScaleMirrorFraming.test.ts`（9）、`tests/url-state/homeEngineSwitch.test.ts`（11）、`tests/url-state/homeEngineSession.test.ts`（10）；
  - `tests/ui/chatWelcomeRebuild.test.ts`（5）、`tests/ui/landingVersionSourceOrder.test.ts`（2）、`tests/ol/locationSearchPlaceholder.test.ts`（5）、`tests/ol/largeFileConfirmDispatch.test.ts`、`tests/layer-tree/coordinatePasteParsing.test.ts`、`tests/cesium/blenderFrameCamera.test.ts`（9）、`tests/cesium/importPipeline.test.ts`。
- `cd frontend && npm run build` → exit 0（8.93s；仅既有 chunk 体积提示）。
- `cd backend && uv run pytest -q` → **532 passed**（24 subtests passed；含 `test_crs_service.py` 37 例 + `test_crs_endpoints.py` 13 例）。
- 仓库门禁全部 exit 0：
  - `CheckStructureTree.py --quiet` → 917/917，漏登记 0 / 幽灵 0；
  - `CheckDocumentation.py --quiet` → 后端 140/140、TODO 顶层 46 / 漏索引 0；
  - `CheckConfigRegistry.py -q` → 通过；
  - `CheckDomainDeps.py frontend/src` → TOTAL 0；
  - `CheckVueParadigm.py frontend/src` → 88 个范式化组件通过；
  - `CheckUiConventions.py` → 硬编码色值 672 ≤ 703，通过；
  - `CheckVersionConsistency.py` → `OK V3.7.43 · README 三处 + CHANGELOG 一致，版本表 3 行`。
- 平台红线扫描（`backend/ deploy/ frontend/src/ .github/`）→ 仅命中已知假阳性 `xray`（云层 `maxRayDistance`），无真阳性；`deploy/.env` 基线检查 → `ENV-BASELINE-OK`。

### Needs Real-Device / Manual Verification

- 英文界面：搜索框占位/按钮、图层面板 title/aria、底图目录中文名保持预期、3D 地形/overlay、AI 欢迎语切语言重建、403 toast 英文、CRS 确认卡片正文与按钮。
- 游客与账号：游客登录/切语言/改偏好无 403 toast 且只存本机；登录账号（真实 `guest_uid: ""` payload）仍能正常拉取/回写偏好；退出登录无残留。
- 2D 缩放到 20–22 级切 3D：相机高度 ≥ 866 m（正俯视视口长边 ≥ 1 km），不动相机切回 2D 原样还原；顶栏 2D→3D 跳转同口径。
- 3D 导入 UTM / 高斯-克吕格 GeoTIFF：后端精确重投影成功（含色表、内部掩膜输出在 QGIS/Cesium 中透明区域正确）；后端失败时投影坐标系明确报错、地理坐标系可降级。
- 拖拽大目录：读取前弹出确认；大量小文件仅 warning；取消后进度回 idle。
- 歧义 CSV/WKT/GeoJSON/SHP：阻断并提示手动指定源坐标系。
- 落地页首屏版本徽章显示 V3.7.43，URL `?v=` 仅更新不回退且不污染缓存。
- 真机触屏 40px 热区（聊天按钮、图层面板、属性面板、TOC、折叠卡、选择器选项）与属性表只读双击缩放。

## 6. 遗留与风险

1. `tests/config/analyticsHashMode.test.ts` 在 HEAD 即失败（`public/min-enhanced.js` `hashMode: true` 与注释/测试冲突），待用户裁决统计口径。
2. 数据导入加载器约 200 条中文 `message.*` / `Error` 文案（`domains/cesium/composables/dataImport/**`、`domains/common/data-import/**`、`LogMonitor.vue` 图例/按钮）仍为硬编码中文（P3，既有模式）；英文界面下导入过程与日志面板提示仍为中文。
3. 其它未改项：KML `fileSizeBytes` 用字符串长度而非字节数；`useAttrStore` `'未命名图层'` 兜底中文；`lat,lng` 双值 ≤90 的固有歧义保持既有启发式；`TOCStyleTab` 字体/符号模板名称仍显示 portrayal 中文数据名；`forgePillLabel` 阴影尾部可能略被裁剪（仅视觉）；`useHomeEngineSwitch` 纯往返判定依赖 0.5 m 高度容差（既有逻辑未动）。
4. 底图目录名称按用户裁决保持中文动态维护（不做英文同步）；英文界面下底图列表/当前底图芯片/历史快照仍显示中文名，属预期。
5. 所有改动均未运行 Git 写命令；会话期间暂存区/工作区被外部（IDE / 并行会话）多次更新，提交前请以 `git status` 实际状态为准。

