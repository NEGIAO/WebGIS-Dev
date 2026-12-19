# 英文 i18n 补全 / 游客偏好 403 / 切 3D 相机贴脸 修复 + V3.7.42 批次全面评审 实施日志

> **版本归并说明（V3.7.43）**：本日志过程阶段按 V3.7.42 记录，最终随暂存批次统一归并为唯一正式版本 **V3.7.43**；正式版本号以根 README 为准，归并与复审见 [V3.7.43 暂存区审查与版本归并日志](2026-12-19-v3743-staged-review-and-consolidation.md)。

> 日期：2026-12-19  
> 版本：保持 **V3.7.42**（仅在 README 版本表首行与 CHANGELOG 顶部条目追加说明，不改版本号）  
> 范围：`frontend/src` 前端为主；评审范围 = 提交 `d0a4fedc6`（V3.7.42，父 `edf313c91`）全部 96 个文件  
> 依据：用户反馈两条 bug 族 + 要求对暂存区（现为该提交）代码做全面 code review；用户明确「不用测试，改代码就行，我自己测试」→ **本轮不做浏览器实测**，仅跑静态校验（typecheck / eslint / vitest / 门禁）保证代码可编译、既有单测不回归。

## 1. 任务目标与验收标准

### 1.1 Bug 族 A：英文界面残留中文 + 游客 403 toast

用户原话：切 English 后搜索框仍是「搜索地名，如：郑州」、底图「高德影像」、AI 问候语中文，且弹中文 toast「请求失败 (403)：Forbidden」，与 V3.7.40 游客偏好 403 同族。

验收标准：

- A1 英文界面下：地名搜索框 placeholder / 搜索按钮 / 服务项标签与说明、图层工具栏标题与 aria-label、底图名称（目录条目、当前底图芯片、3D 底图/地形选择器与 HUD）、HTTP 错误 toast 文案均为英文。
- A2 AI 欢迎语随界面语言切换即时重建；不再依赖中文字符串子串判定模板。
- A3 游客会话：偏好（语言 / 默认底图 / 单位 / 模型）只存本机，不发起账号级写请求；游客登录、切换语言不再出现 403 toast，也不再被远端默认值覆盖本机偏好。
- A4 账号会话行为不变（仍同步远端）；中文界面文案不变。
- A5 `typecheck` / `eslint` / 既有单测不回归；新增逻辑有单测。

### 1.2 Bug 族 B：切 3D 后相机贴脸（E2）

用户原话：HENU湖泊 + HENU-3D.tif 切 3D 后相机 z=80.04，画面是糊的棕色影像，湖的上下文全丢。

验收标准：

- B1 二维处于任意缩放级（含 zoom 20–22）切到 3D，相机正俯视时**视口长边至少覆盖 1 km 地面**，不再出现几十米级相机。
- B2 未触发下限时，镜像视野与二维一致（不再因视场角假设偏小一半）。
- B3 纯往返（切 3D 后不动相机再切回 2D）仍原样还原二维视点；3D→2D 反向换算与新镜像口径一致。
- B4 顶栏跳转（2D zoom → 3D）同口径应用下限；URL 直达 3D（显式相机参数）不强制下限。
- B5 `handleTopBarJumpView` / `buildCesiumQueryPatchFromOl` 之外的既有 `olZoomToCesiumHeight` 调用点行为不变。

### 1.3 评审

对 V3.7.42 提交分 6 个切片做只读评审（前端 CRS 引擎 / 导入管线与大文件确认 / 后端 CRS / Cesium 域 / 图层树与共享 UI / 属性表与二维域），逐条核实后修复确认的真实缺陷；未修的列入遗留。

## 2. 根因分析

### 2.1 英文残留（四类）

| # | 现象 | 根因 |
| --- | --- | --- |
| 1 | 搜索框 / 服务项中文 | `LocationSearch.ts` 的 placeholder prop 默认值与若干 `message.*`、`LocationSearch.vue` 的按钮 `title/aria-label`、`LayerControlPanel.ts` 的 `serviceOptions` 标签与说明均为硬编码中文，尽管 `search.*` 文案键已存在 |
| 2 | 底图「高德影像」等 | 172 个预设 + 307 个图层定义的名称只有中文（294/308 条定义、285/294 条预设含中文），没有任何英文字典；目录注册表 `buildEntries` 原样透出 `preset.label` / `layer.description`；2D 芯片取自静态 `BASEMAP_OPTIONS`，3D 选择器取自静态 `getUnifiedBasemapOptions()` / `terrainOptions`，HUD 取自同一静态数组 |
| 3 | AI 问候语中文 | 欢迎语以**文本**落 localStorage；`updateWelcomeIfNeeded` 用 5 个中文子串判定「是否模板欢迎语」，英文模板永远匹配不上 → 首次以中文创建后永不替换；语言切换时没有任何重建入口 |
| 4 | 中文 toast | 拦截器与 `httpStatusMap` 的网络 / 超时 / 未知错误 / HTTP 状态描述全部硬编码中文；toast 拼接用中文全角逗号；后端结构化 `detail_code`（如 `ACCOUNT_REQUIRED`）没有本地化映射 |

### 2.2 游客 403

- 后端 `POST /auth/preferences` 为 `require_account`（游客 403 `ACCOUNT_REQUIRED`），`GET` 游客可达但只返回默认偏好。
- 前端 `useUserPreferencesStore` 只判断 `getAuthToken()`（游客也有 token）：`loadPreferences` 拉到远端默认值后，本机语言 ≠ 远端默认语言就回写 → 403；`setLanguagePreference` 切语言即 `savePreferences` → 403。调用方虽 `catch`，但拦截器已先弹 toast。
- 连带缺陷：游客的非语言偏好（默认底图 / 单位 / 模型）在每次加载时被远端默认值覆盖并写回本机缓存。

### 2.3 切 3D 贴脸

实测与公式核对：`z = G(zoom) × 视口高 / (2·tan30°)`，zoom 20、纬度 34.82°、视口高 754px 时 `z = 80.04`，与用户报告逐位吻合 → **来源是 2D→3D 视点镜像，而非 3D 内的缩放至图层**（3D 内对湖泊/TIF 的 Blender 取景约 0.8–1.5 km，并不贴脸）。

两个叠加原因：

1. 镜像没有下限：`MIN_CAMERA_HEIGHT = 1` 米、`MAX_OL_ZOOM = 22`，二维可以自由缩放到 22 级，镜像高度线性跟随。
2. 解析模型把 Cesium 的 60° 当成**垂直**视场角，而 Cesium 的 `fov` 作用于视口**长边**（横屏即水平视场角）。宽屏下真实垂直视场角约 35°，实测校正（射线测量）在瓦片未加载时返回 null 而被跳过，于是实际视野只有二维的一半左右，用户感知比数值更贴脸。

另注：2D 图层不会自动进入 3D 场景（设计如此，需把目录节点拖入 3D 场景转换），所以用户在 80 米高度看到的只有被过度放大的底图影像——「糊的棕色影像」。

## 3. 选定方案

### 3.1 镜像取景下限（`viewScale/mirrorFraming.ts`，新增纯函数）

- `resolveCesiumVerticalFov(viewport)`：按 Cesium 规则由视口宽高比推真实垂直视场角（横屏 `2·atan(tan30°/aspect)`，竖屏 60°），镜像换算改传该 `fovY` → 未触发下限时视野与二维一致，且不依赖射线校正是否成功。
- `MIN_MIRROR_FOOTPRINT_METERS = 1000`：`cameraHeightForFootprint()` 由长边视场角反推正俯视高度（恒 866.03 米，与宽高比无关）。换算结果低于该高度时直接取下限，并把尺度校正目标置空（下限高度不对应任何二维分辨率，校正只会把相机拉回去）。
- 3D→2D 反向解析换算同步传入真实 `fovY`，保证往返口径一致。
- 下限只在「由二维视图推导三维相机」的两处生效（引擎切换、顶栏跳转）；URL 显式相机参数与其余 `olZoomToCesiumHeight` 调用点不动。
- 1 km 的取值依据：二维自动定位上限为 zoom 18（`maxZoom: 18`，1536px 宽约 750 米跨度），1 km 仅比它宽约三分之一，属于「切 3D 略带一点上下文」的观感，不至于跳到校区全景。

### 3.2 底图名称：保持中文（用户裁决）

- 初版实现曾新增 `domains/common/basemap/i18n/basemapNamesEn.ts`（172 预设 + 307 图层定义英文名），并让目录注册表 / `BASEMAP_OPTIONS` / 3D 选项按语言取值。
- **用户明确裁决：删除该字典，底图名称不做英文同步**——底图目录由用户动态维护、以中文为准；逐条英文化会带来 600 条名称的持续维护成本与包体膨胀，没有必要。
- 因此回退：删除 `basemap/i18n/` 目录及 `basemapNameLocalization` 单测；`basemapOptions.ts`、`catalog/registry.ts`、`useWaybackCatalog.ts`、`useBasemapCatalog.ts`、`layerUtils.ts` 恢复为中文原名直出（`BASEMAP_OPTIONS.label = preset.label`，注册表缓存只看登记版本）。
- 保留：UI 控件文案（图层面板 title/aria、搜索框与服务源、地形选项 4 项、3D overlay 标签、官方底图前缀、`layer.basemap` 兜底）仍走 i18n——这些是界面句子而非底图目录数据。

### 3.3 搜索 / 工具栏 / TOC 文案

- 接通既有 `search.*` 键，补 `search.submit` 与服务说明键。
- `LayerControlPanel.vue` 约 25 处硬编码 `title` / `aria-label` 与「底图」前缀改走 `t()`，新增 `layerPanel.*` 键组（中英各一份）。

### 3.4 AI 欢迎语

- `buildWelcome()` 产出的消息带 `isWelcome: true`（随会话持久化）。
- `updateWelcomeIfNeeded` 改为「标记优先」：`isWelcome` 为真即替换；无标记的历史消息退回子串判定，并把英文模板特征词补进判定（旧数据兼容）。
- `ChatPanelContent` 监听界面语言变化，调用新增的 `rebuildWelcomes()`：对**全部**会话的首条模板欢迎语按新语言重建，避免切会话后又冒出旧语言。

### 3.5 游客偏好

- store 内新增 `canSyncPreferencesRemotely()`：有 token 且非游客会话。
- `loadPreferences`：游客直接以本机缓存为准，不发 GET（避免默认值覆盖本机偏好）。
- `savePreferences`：游客只落本机并应用运行时（语言即时生效），不发 POST。
- `setLanguagePreference` 的远端写回条件同步收紧。

### 3.6 错误提示本地化

- `httpStatusMap.ts` 增加英文状态描述表，`getHttpStatusMessage(status, language?)` 按语言取值（默认仍中文，既有调用方零改动）。
- 拦截器：网络 / 超时 / 未知错误与「状态码 + 说明」拼接模板走 core 文案 `apiErrors.*`（core 常驻，登录首屏也能命中）；已知后端 `detail_code` 走 `apiErrors.codes.*` 本地化覆盖服务端中文原文。

### 3.7 不做的事

- 不做 2D 图层自动迁入 3D（跨引擎拖拽转换是既有设计，自动化属新功能）。
- 不改 3D 内 Blender 取景的默认距离（模型/单要素近距离观察是其设计目的）。
- 不改后端接口权限（账号级端点保持 `require_account`）。
- 不改版本号；不运行任何 Git 写命令。

## 4. 评审结论与处置

只读评审按 6 个切片进行；前 4 个切片由评审子代理完成，后 2 个切片（图层树与共享 UI、属性表与二维域）因当时子代理额度不足未完成，已按用户要求另起 3 个「评审 + 修复」并行子代理补全（见 §4.1）。

| 切片 | 结论 | 已修复 | 未修（遗留） |
| --- | --- | --- | --- |
| 后端 CRS | **P0** 上传栅格被 GDAL 按内容自动识别驱动（VRT 可读服务器本地文件、WMS 可让服务器外发请求）；P1 `proj4` 丢基准转换（HK80 约 300 m）；P2 错误码 500、尺寸/并发护栏弱、色表/掩膜丢失、`datumWarning` 漏判 | 全部 P0/P1/P2 + 2 个 P3（header 截断、线程池） | 无（分类栅格重采样已由补审子代理修复） |
| Cesium 域 | **P1** 后端 GeoTIFF 重投影请求死代码（FormData 被 JSON 序列化 + 读错响应字段）；**P1** 全球范围矩形「缩放至图层」静默无效；P2 相机延迟契约被绕过、纯模型实体按锚点取景、投影 GeoTIFF 后端失败时静默近似 | P1×2、P2×3（投影坐标系失败改为报错；地理坐标系保留近似）+ P3（user-defined 投影码、原生别名、挤出 min/max） | 加载器内约 200 条中文 `message.*` 文案未接 i18n（P3，见遗留） |
| 导入管线与大文件确认 | 无 P0/P1；P2 拖拽目录大文件确认在读完/解压后才执行；P2 确认卡片在 `aria-busy` 区域内且无焦点/Esc；P3 跳过被记为失败、上传徽标仍写「≤200 MB」、高危只看总体积、卡片全角标点与白色硬编码 | P2×2、P3×4（跳过计数/徽标/高危口径/标点/配色/按钮文案） | 无（overlay `custom`/background 协议已由补审子代理加校验拒绝） |
| 前端 CRS 引擎 | 无 P0/P1；P2 歧义 GeoJSON 静默按 4326 加载；P2 WKT 取最后一个 AUTHORITY 误取内层 GEOGCS/VERTCS、WKT2 `ID` 不识别；P2 OL 专有别名（900913/102100/CRS:84）过校验但重投影失败；P2 后端解析失败整会话缓存；P3 UTM `48N` 不识别、`+proj=` 被大写、HK80 无七参数、CRS 确认卡片正文中文 | P2×4、P3×5（含 HK80 `+towgs84` 与前端确认卡片本地化） | 无（`tabularParser` 头泄漏与 `shpParser` WKT 回退已由补审子代理修复）；前端 `buildCrsDatumWarning` 未加 HK80（本地定义已带 `+towgs84`，无需警告） |
| 图层树与共享 UI（补审） | P2 落地页版本来源顺序（URL `?v=` 被后续候选降回且写进 localStorage）；P2 DMS 坐标粘贴吞下一个方向词；P2 `LayerPropertiesDialog` 硬编码中文；P2/P3 8 处触屏目标 <40px；P3 样式模板标签中文、`forgePillLabel` 极端参数负半径、共享资源计数只数根节点、折叠上传卡非文件拖入也展开、落地页 Cesium 版本号陈旧 | 全部 P2 + P3（见 §4.1） | 字体/符号模板名称仍用 portrayal 中文数据名（既有模式）；`lat,lng` 双 ≤90 的固有歧义保持既有启发式 |
| 属性表与二维域（补审） | P2 ZIP/KMZ/文件夹大文件确认重复弹两次；P2 GeoTIFF GeoKeys 32767 抢占与 `getView()` 可能挂起；P3 取消导入被报为失败；P3 CRS 来源标签中文 / KML `srsName` 误标 inferred；P3 异步兜底中文标签；P3 只读属性表双击缩放失效；P3 窗口按钮双击冒泡到最小化 | 全部 P2 + P3（见 §4.1） | `LogMonitor.vue` 图例/按钮中文（`LogMonitor.ts` 无 `t`，未在范围内）；歧义 CSV/WKT 仍只告警（需与 `useGisLoader` 同步改）；KML `fileSizeBytes` 用字符数；`useAttrStore` `'未命名图层'` 兜底中文 |
| 遗留 P3（补审） | 分类栅格重采样、`# @crs=` 头泄漏为要素属性、SHP `.prj` 权威码失败未回退本地 WKT、overlay 输入无渲染器会永久挂起 | 全部 4 项修复 + 单测（见 §4.1） | 无 |

### 4.1 补审子代理（并行 3 个）的修复明细

- **图层树 + 共享 UI + portrayal + 落地页/版本/主题**：
  - `useLandingGithubAndVersion.ts`：拆分单调可缓存的 `remoteVersion` 与只读 `urlVersion`，`appVersion = computed(() => pickNewerVersion(remoteVersion, urlVersion))`，缓存只写 `remoteVersion`（修复 URL 候选被后续缓存/README 降回、以及 URL 候选被写入 localStorage）；新增 `tests/ui/landingVersionSourceOrder.test.ts`。
  - `coordinateInputHandler.ts`：DMS 粘贴中第一个坐标的前/后方向词与第二个坐标冲突时，把尾随方向词归还第二个坐标（`北纬39°… 西经73°…` 不再交换轴）；新增 `tests/layer-tree/coordinatePasteParsing.test.ts`。
  - `LayerPropertiesDialog.ts/.vue` + 中英 `ui.ts`：新增 `layer.properties.*`、`layer.crsPresetPlaceholder` 并全量接通 `t()`。
  - 触屏 40px：`AccordionCard.vue` 头部、`TOCUploadAndSharedSection.vue` 刷新钮、`TOCPanel.vue` 4 个按钮、`ThemedSelect.vue` 选项、`ChatInputBar.vue` 圆钮、`ChatMessageList.vue` 滚动钮、`LandingView.vue` 主按钮、`LayerPropertiesDialog.vue` 关闭钮。
  - `TOCStyleTab.ts` 模板标签改用 `portrayal.*`；`symbolForge.ts` 圆角半径钳制 ≥0 并跳过非正尺寸描边；`TOCUploadAndSharedSection` 共享计数含嵌套文件、折叠态仅文件拖入展开；`LandingView.ts` Cesium 版本 `1.132` → `1.146`。
- **属性表 + 二维 OpenLayers 域**：
  - `useLayerDataImport.ts`：文件夹/ZIP/KMZ 顶层不再重复调用 `confirmLargeFileImport`（由 `useGisLoader.dispatch` 统一确认）；取消导入映射回 `phase: 'idle'` 不再报失败；新增 `tests/ol/largeFileConfirmDispatch.test.ts`。
  - `rasterLayerFactory.ts`：GeoKeys 优先取非 32767 的投影码再回退地理码；投影解析失败时显式传入并关闭 OL 异步 lookup，避免 `getView()` 挂起。
  - `kmlTextHelpers.ts` / `vectorImportPipeline.ts` + 中英 `misc.ts`：CRS 来源标签走 `importCrs.source*` 文案；KML 含 `srsName=` 记为 `declared`。
  - `LayerControlPanel.ts`：移除异步兜底中文 `label`，使用本地化 `common.loadFailed`。
  - `AttributeTable.ts/.vue`：只读模式单元格双击不再吞掉行双击缩放；窗口控制按钮 `@dblclick.stop` 防止冒泡触发最小化。
- **遗留 P3**：
  - `backend/core/crs_service.py` `_select_resampling`：调色板→nearest、浮点→bilinear、3+ 波段 `uint8` 影像→bilinear、其余整型多波段→nearest；`tests/test_crs_service.py` 新增 `TestSelectResampling`。
  - `tabularParser.ts`：`crs|srid|epsg` 头键不再写入首个要素属性；新增 `tests/data-import/tabularCrsHeader.test.ts`。
  - `shpParser.ts`：权威码解析失败时先回退 `ensureProjectionAvailable(prjText)` 本地 WKT 注册；新增 `tests/crs/shpPrjWktFallback.test.ts`。
  - `pipeline/service.ts`：`waitForInput({ display: 'overlay' })` 对非 `crs-confirm`/`large-file-confirm` 类型或 `activity === 'background'` 抛 `ImportPipelineError('INPUT_INVALID')`；新增 `tests/data-import/inputDisplayGuard.test.ts`。

> 前端 CRS 引擎评审的 P3「HK80 无七参数」：后端 `resolve_crs_definition` 现对 2326 追加 `+towgs84=-162.619,-276.959,-161.764,0.067753,-2.243648,-1.158828,-1.094246`；前端本地 `REGIONAL_DEFS['EPSG:2326']` 同步补齐同一组参数，保证矢量（前端 proj4）与栅格（后端 GDAL）结果一致。

## 5. 改动文件清单

### 5.1 Bug 修复（本轮新增）

| 文件 | 改动 |
| --- | --- |
| `frontend/src/domains/common/utils/viewScale/mirrorFraming.ts`（新） | 真实垂直视场角 `resolveCesiumVerticalFov`、最小取景跨度 `MIN_MIRROR_FOOTPRINT_METERS = 1000`、`cameraHeightForFootprint` / `mirrorFootprintMeters` / `applyMirrorFootprintFloor` |
| `frontend/src/domains/common/utils/viewScale/index.ts` | 导出 `mirrorFraming` |
| `frontend/src/app/composables/useHomeEngineSwitch.ts` | 镜像换算传真实 `fovY`、应用下限并清掉被下限覆盖时的校正目标、3D→2D 解析回退同口径、顶栏跳转同口径、`normalizeViewportSize`、zdebug 增字段 |
| `frontend/src/api/backend/authEndpoints.ts` | `apiAuthUpdatePreferences(payload, config)` 支持 `silent` |
| `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts` | `canSyncPreferencesRemotely()`；游客/未登录 `loadPreferences` / `savePreferences` / `setLanguagePreference` 只落本机；登录回写 `silent: true` |
| `frontend/src/api/httpStatusMap.ts` | `HTTP_STATUS_MAP_EN`、`getHttpStatusMessage(status, language)`、`buildHttpErrorMessage` 语言参数 |
| `frontend/src/api/blobError.ts` | `readErrorPayload(data, status, language)` 英文兜底文案 |
| `frontend/src/api/backend/client.ts` | `apiMessageLanguage()`、`localizeDetailCode()`（8 个结构化码）、全部 toast 走 `apiErrors.*`、`getHttpStatusMessage(..., language)`、`silent` 透传 |
| `frontend/src/locales/core/{en-US,zh-CN}.ts` | `apiErrors.*`（含 `codes.*`）；`importCrs*` 卡片正文键组；`importLarge*` / `importCrs*` 值模板；`importCrsConfirmCancel` 改「跳过此数据集」 |
| `frontend/src/domains/common/chat/composables/useChatSession.ts` | `isTemplateWelcome`（标记优先 + 中英特征短语回退）、`rebuildWelcomes`（全部会话）、`updateWelcomeIfNeeded` 复用 |
| `frontend/src/domains/common/chat/components/ChatPanelContent.ts` | `buildWelcome` 加 `isWelcome: true`；监听 `language` 等语言包就绪后 `rebuildWelcomes` |
| `frontend/src/domains/ol/search/components/LocationSearch.ts` / `.vue` | placeholder / 服务源列表按语言默认值；失败/POI 提示走 `search.*`；提交按钮 `search.submit` |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` / `.vue` | `serviceOptions` 走 `search.*`；模板约 40 处 `title`/`aria-label`/`data-label`/占位符/右键菜单/「底图」前缀走 `layer.*` |
| `frontend/src/locales/{en-US,zh-CN}/ui.ts` | `layer.*` 新增约 55 个键（图层面板模板、地形选项、3D overlay、官方底图前缀、历史快照等）；`fileSizeLimit` 改写；删除死键 `fileOversizeSelected` / `fileOversizeFolder` |
| `frontend/src/locales/{en-US,zh-CN}/search-shell.ts` | `search.submit`、`providerShort`、`providerDesc`、`providersRecommended` |
| `frontend/src/domains/common/basemap/basemapOptions.ts` | ~~`localizeBasemapName` + 语言 getter~~ → 已按用户裁决回退为 `label: preset.label`（底图名保持中文） |
| `frontend/src/domains/common/basemap/catalog/registry.ts` | ~~语言缓存 + 英文名~~ → 已回退为按登记版本缓存、中文原名直出 |
| `frontend/src/domains/common/basemap/useWaybackCatalog.ts` | 无改动（`历史 ${date}` 保持中文） |
| `frontend/src/domains/ol/layer/composables/useBasemapCatalog.ts` | 仅兜底改走 `layer.basemap`（当前底图名仍取 `BASEMAP_OPTIONS` 中文 label） |
| `frontend/src/domains/cesium/composables/layers/layerUtils.ts` | `terrainOptions` getter 走 `layer.terrain*`（UI 文案本地化）；底图选项恢复原样 |
| `frontend/src/domains/cesium/composables/layers/useCesiumLayers.ts` | 自定义图源提示、4 个 overlay 标签与描述走文案 |
| `frontend/src/domains/cesium/composables/layers/imageryProviderBuilders.ts` | 官方底图前缀/兜底名走文案 |
| `frontend/src/domains/common/app/useLocale.ts` | 导出 `getLocaleLanguage()` |

### 5.2 评审修复

> 追加（用户实测反馈）：**搜索框占位消失**——`LocationSearch` 的 `placeholder` / `services` 既是 prop 名又是组件内原型 getter；Vue 模板只认 setupState 的 own 属性，原型 getter 被同名 prop（默认空串 / 空数组）遮蔽。已改为 own computed 字段 `placeholderText` / `serviceList` 并在模板绑定新名字；新增 `frontend/tests/ol/locationSearchPlaceholder.test.ts`（5 例）回归。
>
> 追加（用户裁决）：底图名称不做英文同步，`basemap/i18n/basemapNamesEn.ts` 及 `basemapNameLocalization.test.ts` 已删除，相关注册表/选项恢复中文原名直出。

| 文件 | 改动 |
| --- | --- |
| `backend/core/crs_service.py` | TIFF 魔数嗅探 + `open(driver="GTiff")`；`UnsupportedRasterError`；无地理参考/垂直坐标系拒绝；输出像元上限 16M；`_resolve_datum_shift`（TransformerGroup Helmert → `+towgs84`）、`_crs_proj4`、`_has_effective_towgs84`、`_crs_for_datum_check`；调色板色表与内部掩膜保留；`_nodata_for_masked_raster` |
| `backend/api/crs.py` | `RasterioError` → 400（不回显内部路径）、`CRSError` → 400、其余 → 500 + 日志；`BoundedSemaphore(2)`；`raster_upload_size_guard` ASGI 中间件（声明 Content-Length 超限 413）；响应头截断 |
| `backend/app.py` | 注册 `raster_upload_size_guard`（CORS 之前） |
| `backend/api/external_proxy.py` | `get_epsg_proj4` 改 `asyncio.to_thread` |
| `backend/tests/test_crs_service.py` | 新增 VRT/伪魔数/截断/无地理参考/垂直 CRS/像元上限/色表/掩膜/HK80 towgs84/全零 TOWGS84/裸 PROJ 串用例 |
| `backend/tests/test_crs_endpoints.py`（新） | 路由级 12 例：身份依赖、匿名 401、合法重投影、VRT/WMS 拒绝、截断 400、空/无地理参考 400、413、声明超限中间件、超长 source_crs/非法 target、响应头截断、信号量 |
| `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts` | `reprojectGeoTiffViaBackend` 重写：`Content-Type: null`、`silent`、`signal`、读 `response.data` 与 `X-Datum-Warning`、返回成功/失败结构；`detectCRS` 遇 `ProjectedCSTypeGeoKey === 32767` 返回 null；深导入 `@/api/backend/client` |
| `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts` | 使用新返回结构 + 取消处理 + 投影坐标系失败直接报错/地理坐标系允许近似；`datumWarning` 写入记录并 warning；`isNativeCrs`；旧 tiff 句柄关闭 |
| `frontend/src/domains/cesium/composables/camera/blenderFrameCamera.ts` | `frameRectangle` 全球范围回退 `camera.flyTo({destination})`；`computeEntitiesBoundingSphere` 增 `hasGeometry`，`frameEntities` 对纯模型实体返回 false；挤出按 min/max 绝对高度采样 |
| `frontend/src/domains/cesium/composables/dataImport/cesiumImportResources.ts` | 相机代理新增 `flyToBoundingSphere` 延迟到 `afterCommit` |
| `frontend/src/domains/common/data-import/decompressor.ts` | 新增 `measureUploadPayload`（递归 `entry.file()` 只读元数据） |
| `frontend/src/domains/common/data-import/useGisLoader.ts` | 大文件确认前置到 flatten 之前 + 兜底；歧义 GeoJSON 抛 `createUnsupportedProjectedCrsError` |
| `frontend/src/domains/common/data-import/largeFileConfirm.ts` | 高危档只看 `maxFileBytes` |
| `frontend/src/domains/ol/data-import/vector/vectorImportPipeline.ts` | `cancelled` 单列 `skippedCount` 并计入进度/汇总；歧义 GeoJSON 阻断 |
| `frontend/src/domains/common/shell/GlobalLoading.vue` / `.ts` | `aria-busy` 随待确认卡片切换、卡片 `aria-live="assertive"`、聚焦主按钮 + Esc 跳过、卡片文案模板化、配色改主题令牌 |
| `frontend/src/domains/common/layer-tree/components/TOCUploadAndSharedSection.ts` / `.vue` | 上传徽标改为「≥ 50 MB」+ 新 `fileSizeLimit` 文案 |
| `frontend/src/domains/common/data-import/crs/crs-engine.ts` | 顶层 CRS 节点 AUTHORITY/ID 扫描；UTM `zone 48N`/`48S`；`WGS_1984` 识别；`normalizeCrs` 保留 `+proj=` 并归一别名 |
| `frontend/src/domains/common/data-import/crs/crsUtils.ts` | 别名归一（CRS84 各写法、900913/102100/102113）；负缓存只在 400/404；新增 `isGeographicCrs` |
| `frontend/src/domains/common/data-import/crs/crsConfirm.ts` | 原生别名补全；卡片正文/提示/取消文案走 core `common.importCrs*` |
| `frontend/src/domains/common/data-import/crs/crsPresets.ts` | `buildCrsDatumWarning` 走文案；HK80 本地定义补 `+towgs84`；`isProj4String` 大小写不敏感 |
| `frontend/tests/**`（新增/更新） | 见 §6 测试清单 |

### 5.3 文档

- `Docs/Guide/frontend-structure.md`（新增 2 个源文件条目 + 本批回归段落）、`Docs/Guide/backend-structure.md`（`test_crs_endpoints.py`）、`README.md`（V3.7.42 行追加）、`Docs/Guide/CHANGELOG.md`（V3.7.42 追加条目）、本日志。

## 6. 验证结果

> 用户明确指示「不用测试，改代码就行，我自己测试」→ **本轮未做浏览器实测**；以下为静态校验与单测结果（均为最终编辑之后运行）。

### Automated Verified

- `cd frontend && npm run typecheck` → exit 0。
- `cd frontend && npx eslint src --max-warnings=0` → exit 0（中途 `crsUtils.ts` 1 处 `no-useless-assignment` 已修正；补审期间该行被外部格式化回 `= false`，已再次改为无初值声明并通过）。
- `cd frontend && npx vitest run` → **965 用例中 964 通过**；唯一失败 `tests/config/analyticsHashMode.test.ts` 为 HEAD 既有失败（`public/min-enhanced.js` `hashMode: true`，本次未触碰）。新增/扩充用例全部通过：
  - `tests/map-view/viewScaleMirrorFraming.test.ts`（9）：长边 60°→垂直视场角、z=80.04 旧口径复现、下限 866.03 m、边界连续性、非法高度返回 null、镜像与二维视口跨度一致；
  - `tests/url-state/homeEngineSwitch.test.ts`（11）、`tests/url-state/homeEngineSession.test.ts`（10）：真实视场角/下限/已有上下文不抬高/往返幂等；
  - `tests/auth/preferencesGuestLocalOnly.test.ts`（6）、`tests/auth/preferencesRace.test.ts`（2）、`tests/auth/clientErrorLocalization.test.ts`（5）；
  - `tests/ui/chatWelcomeRebuild.test.ts`（5）、`tests/ui/landingVersionSourceOrder.test.ts`（2）；
  - `tests/cesium/blenderFrameCamera.test.ts`（9）、`tests/cesium/importPipeline.test.ts`（23，含 `flyToBoundingSphere` 延迟）；
  - `tests/data-import/largeFileConfirm.test.ts`（6，含多小文件仅 warning、FileSystemEntry 只读元数据测体积）、`tests/data-import/tabularCrsHeader.test.ts`、`tests/data-import/inputDisplayGuard.test.ts`；
  - `tests/crs/crsEngineReviewFixes.test.ts`（9）、`tests/crs/multiCrsImport.test.ts`（13）、`tests/crs/shpPrjWktFallback.test.ts`；
  - `tests/ol/locationSearchPlaceholder.test.ts`（5，搜索占位修复）、`tests/ol/largeFileConfirmDispatch.test.ts`（归档不重复确认/直传确认/取消回 idle）；
  - `tests/layer-tree/coordinatePasteParsing.test.ts`（5）。
- `cd frontend && npm run build` → exit 0（产物已生成）。
- 仓库门禁全部 exit 0：`CheckStructureTree.py`（917/917，补登记 `mirrorFraming.ts`）、`CheckDocumentation.py`（后端 140/140，补登记 `test_crs_endpoints.py`）、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（TOTAL 0）、`CheckVueParadigm.py`（88 个范式化组件）、`CheckUiConventions.py`（硬编码色值 672 ≤ 703，本次未新增）、`CheckVersionConsistency.py`（V3.7.42，README 三处 + CHANGELOG 一致）。
- `cd backend && uv run pytest -q` → **532 passed**（含 `tests/test_crs_service.py` 37 例 + `tests/test_crs_endpoints.py` 13 例 = CRS 50 例）。

### Needs Real-Device / Manual Verification

- 英文界面：搜索框占位与按钮、图层面板 title/aria、底图目录与当前底图芯片、3D 底图/地形选择器与 HUD、AI 欢迎语（切语言即时重建）、403 toast 英文文案。
- 游客会话：登录后无 403 toast、切语言/改默认底图仅本机生效；刷新后仍保留。
- 2D 缩放到 20–22 级后切 3D：相机高度应 ≥ 866 m（正俯视视口长边 ≥ 1 km），往返 2D 原样还原。
- 3D 内导入 UTM / 高斯-克吕格 GeoTIFF：应走后端精确重投影（不再出现 422 toast），TOC 定位全球范围 GeoTIFF/服务不再无响应。
- 拖拽大目录到上传区：应在读取前弹出确认；大量小文件（3D Tiles 目录）只给普通警告。
- 歧义 GeoJSON（如带号前缀平面坐标）：应提示手动指定源坐标系而非静默落图。
- 非原生 CRS 确认卡片英文界面正文与按钮文案（含「跳过此数据集」）。
- 真实设备触屏下 `GlobalLoading` 卡片按钮 ≥40px、Esc/焦点行为（桌面键盘）。

## 7. 遗留与风险

1. **数据导入加载器约 200 条中文 `message.*` / `Error` 文案**（`domains/cesium/composables/dataImport/**`、`domains/common/data-import/**`、`LogMonitor.vue` 图例/按钮）仍为硬编码中文，未接入 i18n（P3，属既有模式）；英文界面下导入过程与日志面板的提示仍会是中文。
2. `tests/config/analyticsHashMode.test.ts` 既有失败未处理（HEAD 问题，不在本轮范围）。
3. 补审中确认但未改的项：KML `fileSizeBytes` 用字符串长度而非字节数；`useAttrStore` `'未命名图层'` 兜底中文；`lat,lng` 双值 ≤90 的固有歧义保持既有启发式；`TOCStyleTab` 字体/符号模板名称仍显示 portrayal 中文数据名（既有模式）；`forgePillLabel` 阴影尾部可能略被裁剪（仅视觉）。（歧义 CSV/WKT 坐标已在 V3.7.43 复审改为阻断并补测，见 v3743 日志。）
4. `useHomeEngineSwitch` 纯往返判定依赖 0.5 m 高度容差（既有逻辑未动）。
5. 底图目录名称按用户裁决保持中文（不做英文同步）；英文界面下底图列表/当前底图芯片/历史快照仍显示中文名，属预期。
6. 所有改动均未运行 Git 写命令；`git status` 中新增/修改文件由外部（IDE/用户）部分暂存，提交由用户自行完成（本批次最终统一归并为 **V3.7.43**，见 v3743 日志）。
