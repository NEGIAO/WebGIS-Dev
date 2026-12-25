# AI 影像地理重建（georef）最后一环：影像矢量化（Raster-to-Vector）与地图自动回流

> **日期**：2026-12-25
> **基准版本**：V3.7.52（仓库现有 `georef` 架构）
> **状态**：设计已确认，实施中

---

## 一、背景与目标

打通 `WebGIS-Dev` 中 `georef` 子域的最后一环：**“带坐标 GeoTIFF / AI 分类与透明底 PNG → 精确 RFC 7946 (WGS84) GeoJSON → 自动加载至地图并登记 TOC 分色展示及量测”**，并同步重构 `GeorefStudio` Step 3 交互与 UI 结构。

### 硬边界与约束
1. **纯本地计算、零新增依赖**：不接入外部 AI API，不挂载 `/proxy/*` 或 `/tiles/*`，不扣减下载配额；仅复用镜像已有库（`rasterio 1.4.4`、`numpy 2.4.6`、`Pillow 13.0.0`、`shapely 2.2.0`、`pyproj 3.7.2`）。
2. **严格域隔离**：`frontend/src/domains/common/data-import` 严禁直接导入 `@ol/*` 或 `@cesium/*`，自动上图走 `restore-ready` → `SidePanel` → `useHomePanels.ts` → `importIntoActiveScene` 管线。
3. **安全与并发对齐**：新端点沿用 `require_login`、`throttle.py` 滑动窗口限频（`/vectorize/inspect` 比照 `/estimate` 免限频）、`_GEOREF_SEMAPHORE` 并发闸、`run_in_threadpool` 卸载 CPU 密集计算、`read(LIMIT + 1)` 体积门禁、TIFF 固定 `driver="GTiff"` 双重防护（禁止将 TIFF 交给 Pillow 解码，防止 CVE-2026-137940 风险）、500 不泄露内部堆栈或 `/vsimem`。
4. **UI 约定合规**：新前端文件零硬编码 6 位 hex（兜底色复用 `classification.ts` 的 `DEFAULT_OTHER_COLOR`）、零 `transition: all`、零内联 `<svg>`、零原生 `<select>`（统一 `ThemedSelect`）、`pointer: coarse` ≥40px 触控区。

---

## 二、关键算法与架构决策

### 2.1 双入口统一加载
- **GeoTIFF 直入**：TIFF 魔数（`II*\x00` / `MM\x00*` / `II+\x00` / `MM\x00+`）→ `MemoryFile(data).open(driver="GTiff")` → 先校验尺寸（`1..8192`）与波段数（`1..16`）再读像素；优先使用内置 `crs` + `transform`（无需 `.georef.json`），支持 alpha 波段与 `dataset_mask` 合并。
- **PNG / JPEG / WebP**：沿用 `georef_engine.py` 的 `_inspect_png_truncation`、`ALLOWED_PIL_FORMATS` 尺寸预检、`_validate_png_pixel_stream` 与 `_transparency_state`；坐标优先取上传 sidecar，其次回落 PNG 内嵌 `tEXt['georef']`，按同套范围守恒公式现算 `Affine(width_m / W, 0, x0, 0, -height_m / H, y0)`。

### 2.2 浅色底图防吞没两项实测调优（用户拍板）
1. **预检主色聚类（`inspect_raster_for_vectorize`）**：
   - 将粗量化精度从 5-bit 提升至 **6-bit**（`r >> 2, g >> 2, b >> 2`，每通道 64 级）。
   - 将贪心归并 RGB 欧氏距离阈值收紧至 **`<= 11.0`**（落于用户要求 `10~12` 区间内），避免高德等浅色系底图中校园底色 `#DCE9EF` 与建筑 `#EFF1EC`（距离 20.8）、外背景 `#FCF9F2` 与建筑（距离 16.4）被合并吞没。
   - 最小占比过滤放宽至 `0.2%`，两轮质心精炼仅用距离 `<= 16.0` 的近邻像元更新均值，且精炼后不再二次合并。
2. **多色板分类（`color_classes`）**：
   - 接收前端未勾选主色列表 `background_colors`，作为 **`class_id = 0` 的竞争背景原型**与已选类别原型一起参与最近 RGB 欧氏距离竞争（已选色优先于同名背景色）。
   - `color_tolerance` 默认值由 48 收紧至 **`22.0`**（高级设置中仍可手动调节 `1..200`）。

### 2.3 形态学去噪、拓扑与测地线计算
- `morph_clean=True` 时先执行 `rasterio.features.sieve` 剔除孤立碎点（避免 3×3 腐蚀削没 2px 细路），再执行非侵占式 3×3 闭运算（仅填补 `label_map == 0` 的 1px 内部空洞，不侵占邻类）。
- 源坐标系下执行 `rasterio.features.shapes`、内环保留开关（`keep_holes`）、保拓扑 `simplify(simplify_px * sqrt(|det(transform)|), preserve_topology=True)` 与 `make_valid`（仅保留面几何）。
- 复用 `vector_engine.py` 的 `_cached_transformer`、`shapely.transform`、`_orient_rfc7946`（投影后执行，保证外环逆时针 / 内环顺时针）与 `_roundtrip_tolerance` 四角+中心逆投影自检。
- 使用 `pyproj.Geod(ellps="WGS84").geometry_area_perimeter` 计算真实测地线 `area_m2` 与 `perimeter_m`，按 `min_area_m2` 滤除碎斑，限制最大要素数 `20,000`。
- 每个 Feature `properties` 写入：`class`、`class_cn`、`source_color`、`area_m2`、`perimeter_m`、`pixel_area`。

### 2.4 前端 UI 重构与自动分色回流
- Step 3 升级为 **2×2 模式切换网格**（`栅格 GeoTIFF` | `影像矢量化` / `2D 矢量` | `3D 模型`），附 `@lucide/vue` 图标与双主题令牌样式。
- 栅格回注成功后展示紧凑结果卡，并提供**「继续矢量化」**一键按钮，直接将内存中的 GeoTIFF（及当前 sidecar）载入矢量化工作台。
- 独立拆分 `GeorefVectorizeWorkbench.vue/.ts` + `useGeorefVectorize.ts` + `georefVectorizeUtils.ts`，保持 `GeorefStudio.ts` 简洁不超门禁上限；支持 Alpha 极简视图、多色色卡勾选/改名/合并/拆分与可折叠高级设置。
- 扩展 `restore-ready` 事件载荷（向后兼容栅格），生成唯一值渲染 `StyleDocument`（`renderer: { type: 'unique', field: 'class' }`、`symbolOverrides: {}`、`label.field = 'class_cn'`），经 `useHomePanels.ts` → `importIntoActiveScene` 直通 `useLayerDataImport.ts` 单文件 GeoJSON 分支实现自动分色渲染、缩放视野、登记 TOC 与属性点击查询。

---

## 三、拟新增/修改文件

- 后端新增：`backend/domains/tiles/georef/vectorize_engine.py`、`backend/tests/test_georef_vectorize.py`
- 后端修改：`backend/domains/tiles/georef/router.py`、`backend/app.py`
- 前端新增：`frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts`、`frontend/src/domains/common/data-import/composables/useGeorefVectorize.ts`、`frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue`、`frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.ts`、`frontend/tests/georef/georefVectorizeApi.test.ts`、`frontend/tests/georef/georefVectorizeWorkflow.test.ts`
- 前端修改：`frontend/src/api/georef.ts`、`frontend/src/domains/common/data-import/gisUploadPayload.ts`、`frontend/src/domains/common/data-import/utils/georefPromptBuilder.ts`、`frontend/src/domains/common/data-import/composables/useGeorefRestore.ts`、`frontend/src/domains/common/data-import/components/GeorefStudio.vue`、`frontend/src/domains/common/data-import/components/GeorefStudio.ts`、`frontend/src/app/composables/useHomePanels.ts`、`frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`
- 文档同步：`Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`

---

## 四、验收标准

1. 后端 pytest 全绿（覆盖 GeoTIFF 直入、PNG+sidecar/内嵌 PNG、高德浅色系防吞没回归、Alpha 提取、多色合并、内环空洞开关、RFC 7946 环序、测地线面积周长、CORS 响应头暴露、400/413/VRT/500 安全边界）。
2. 前端 vitest、typecheck、eslint (`--max-warnings=0`) 与 `npm run build` 全绿。
3. 全仓 9 项一致性门禁（结构树、文档、配置登记、领域依赖、Vue 范式、UI 约定、版本一致性、架构防腐化、包体积预算）全部通过。

---

## 五、验证结果（已回填）

> 说明：过程中发现并修复 3 项门禁/类型问题：① `vectorize_engine.py` 初版 930 行超出 `CheckArchGuardrails.py` 850 行上限，收紧排版后压至 <850 行；② `useHomePanels.ts` 传入 `ImportIntake` 多余 `file` 属性，移除后通过 `vue-tsc`；③ `HomeView` gzip 包体积因静态/动态导入 `georefVectorizeUtils.ts` 超出基线，最终将 `buildVectorizedPresentationFromGeoJsonText` 兜底与 `ImportIntake` 构造整体收口至懒加载 `GeorefStudio` 分片（`useGeorefRestore.ts` / `useGeorefVectorize.ts`），`useHomePanels.ts` 精简为纯透传委托，`home_view_gzip_kb` 降至 `205.26 kB`（低于基线 `205.34 kB` `-0.08 kB`）。

### Automated Verified
- **后端单测与回归**：
  - `cd backend; uv run pytest -q` → `753 passed, 4 warnings, 24 subtests passed in 9.04s`（此前全量运行，之后仅排版收紧 `vectorize_engine.py`）。
  - `cd backend; uv run pytest tests/test_georef_vectorize.py -q` → `6 passed, 2 warnings in 0.94s`（`vectorize_engine.py` 最终收紧后复验，覆盖高德浅色底图防吞没、EPSG:4326 GeoTIFF 直入、PNG+sidecar/内嵌 tEXt、多色合并与内环空洞 RFC 7946 环序、Alpha 模式拒不透明图与碎斑过滤、HTTP 契约/VRT 伪装 400/413/500 防泄露/CORS 响应头暴露）。
  - `cd backend; uv run pytest tests/test_georef_vectorize.py tests/test_georef_restore_endpoints.py tests/test_georef_restore_vector.py tests/test_georef_restore_alpha.py tests/test_georef_pillow_hardening.py tests/test_cors_middleware.py -q` → `55 passed, 2 warnings in 1.70s`。
- **前端校验与构建（最终编辑后全量复验）**：
  - `cd frontend; npm run typecheck` → `TYPECHECK=0`
  - `cd frontend; npx eslint src --max-warnings=0` → `ESLINT=0`
  - `cd frontend; npx vitest run tests/georef/` → `Test Files 6 passed (6), Tests 25 passed (25)`（含 `georefVectorizeApi.test.ts` 与 `georefVectorizeWorkflow.test.ts`，覆盖响应头缺失兜底与 `intake` 载荷契约）
  - 此前全量 `cd frontend; npx vitest run` → `Test Files 176 passed (176), Tests 1169 passed (1169)`
  - `cd frontend; npm run build` → `BUILD=0`（`GeorefStudio` 68.46 kB / gzip 19.32 kB；`HomeView` 681.45 kB / gzip 213.25 kB）
- **仓内一致性与包体积门禁（最终编辑后复验）**：
  - `python Scripts/CheckStructureTree.py --quiet` → `TREE=0`（1036/1036，0 漂移）
  - `python Scripts/CheckDocumentation.py --quiet` → `DOC=0`（后端 199/199，TODO 46/46，0 漂移）
  - `python Scripts/CheckConfigRegistry.py -q` → `CFG=0`
  - `python Scripts/CheckDomainDeps.py frontend/src` → `DEPS=0`（TOTAL: 0）
  - `python Scripts/CheckVueParadigm.py frontend/src` → `VUE=0`（90 个范式化组件全部通过）
  - `python Scripts/CheckUiConventions.py` → `UI=0`（`z-index=0`、`<select>=0`、`<svg>=12/12`、`hex=172/172`，零回退）
  - `python Scripts/CheckArchGuardrails.py --quiet` → `ARCH=0`（FE SCC=0、BE SCC=0、barrels=7/7、inlineVue>150=0、TS>700=23/23、PY>850=2/2）
  - `python Scripts/CheckBundleBudget.py` → `BUNDLE=0`（PASS：`home_view_gzip_kb 205.26 kB` vs 基线 `205.34 kB` `-0.08`、`entry_closure_gzip_kb 85.26 kB` vs `85.27 kB` `-0.01`、`cesium_container_gzip_kb 186.03`、`entry_js_gzip_kb 23.78`、`landing_view_gzip_kb 13.77`）
- **既有未变更基线差异（透明记录，未越权修改）**：
  - `python Scripts/CheckVersionConsistency.py` → FAIL（`README=V3.7.52` vs `CHANGELOG=V3.7.54`，属本任务前的仓库基线状态）。

### Needs Real-Device / Manual Verification
- 真实浏览器亮/暗色双主题下打开 `GeorefStudio` Step 3 2×2 模式网格、`GeorefVectorizeWorkbench` 色卡合并/拆分、可折叠高级设置与「栅格回注 → 继续矢量化」一键流转的视觉与交互 QA。
- 真实高德/AI 分类影像与透明底 PNG 在运行中前后端联调环境下的矢量化精度、自动加载至 OpenLayers 地图后的分色着染、TOC 图层显隐/透明度/标注开关（`class_cn`）、点击属性查询（`class` / `class_cn` / `area_m2` / `perimeter_m` / `source_color` / `pixel_area`）与量测工具联动验证。
- 移动端真机（含 iOS Safari / `pointer: coarse`）≥40px 触控命中区、横向无溢出与文件选择/下载行为复验。

---

## 六、热修复记录（2026-12-25）：切换「影像矢量化」触发 Vue 渲染崩溃

- **现象**：在浏览器点击 Step 3「影像矢量化」后，控制台报错 `Unhandled error during execution of component update`（`useGeorefRestore.ts:91`），并级联出现 `Cannot read properties of null (reading 'placeholder')` 与 `Cannot set properties of null (setting '__vnode')`。
- **根因**：`GeorefVectorizeWorkbench.ts` 的 `Instance` 类通过 ES6 原型 getter 重命名暴露了 props（`get ctrl()` 对应 `controller`、`get isDisabled()` 对应 `disabled`）。Vue 3 运行时代理 `setupState` 用 `hasOwn(setupState, key)` 查找，命中不了原型 getter；回退 `props` 时又找不到 `ctrl` / `isDisabled`，导致首帧渲染 `_ctx.ctrl` 为 `undefined`、`subTree` 滞留 `null`，在后续组件更新时触发 Vue 3.5 `resolveAsyncComponentPlaceholder(null)` 与 `patchElement` 级联崩溃。
- **修复**：
  - `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.ts`：将 `get ctrl()` / `get isDisabled()` 改为与 prop 同名的 `get controller()` / `get disabled()`，同步替换类内 `this.ctrl.`。
  - `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue`：模板内全部 `ctrl.` → `controller.`、`isDisabled` → `disabled`，直接按真实 prop 名读取。
  - `frontend/tests/georef/georefVectorizeWorkflow.test.ts`：新增真实客户端编译模板 + `Instance` 挂载/更新回归测试（覆盖初始空态、Alpha 模式、多色合并 `merged-tags`、高级设置展开、摘要卡与卸载，断言零 error / 零 warning）。
- **复验**：
  - `cd frontend; npm run typecheck` → `TYPECHECK=0`
  - `cd frontend; npx eslint src --max-warnings=0` → `ESLINT=0`
  - `cd frontend; npx vitest run tests/georef/` → `6 files / 26 tests passed`
  - `cd frontend; npm run build` → `BUILD=0`
  - `python Scripts/CheckBundleBudget.py` → `BUNDLE=0`（`home_view_gzip_kb 205.26 kB` vs 基线 `205.34 kB`）
  - `CheckVueParadigm.py` / `CheckUiConventions.py` / `CheckArchGuardrails.py` / `CheckDomainDeps.py` → 全部退出码 0。

---

## 七、掩膜清洗与亚像素轮廓平滑重构（2026-12-25）

### 7.1 问题根因
实测高德纠偏底图 GeoTIFF 矢量化结果暴露两项视觉与几何缺陷：
1. **1–2 px 抗锯齿“包边鬼影”**：旧版仅执行 `sieve` + 3×3 非侵占闭运算，未对非线状类执行半径 2 的开运算，也未过滤极细环形/条带多边形，导致绿地、河道、建筑外圈残留 1–2 px 错分类过渡丝带。
2. **90° 像素台阶与斜线锯齿**：`rasterio.features.shapes` 在源坐标系下沿像素边界输出正交折线，裸 `simplify` 无法消除密集台阶与弧线折角，且在 EPSG:4326 经纬度下直接按各向同性距离抽稀会扭曲角度与半宽判定。

### 7.2 架构与算法设计（零新增依赖）
为保持单文件低于 `CheckArchGuardrails.py` 的 850 行上限，新增纯 `math + numpy + rasterio.features.sieve + shapely` 模块 `backend/domains/tiles/georef/vectorize_geometry.py`，由 `vectorize_engine.py` 编排调用：
1. **两道防线消灭 1–2 px 抗锯齿包边**：
   - **5×5 近似圆盘开运算核**（Minkowski 分解 $\text{H}_{1\times 3} \oplus \text{V}_{3\times 1} \oplus \text{Cross}_{3\times 3}$，等价 21 点半径 2 圆盘）：对非线状类先腐蚀再膨胀（腐蚀用 `mode="edge"` 保护画幅边缘，膨胀用 `mode="constant", constant_values=False`），利用反扩张性质保证不侵占他类；线状/道路类（`is_linear_class` 识别 `road`/`street`/`道路` 等）跳过开运算以免抹除 2–4 px 细路。
   - **细长条带几何过滤**（`filter_thin_ribbons`）：在像素坐标系下逐分量计算 `mean_half_width = area / length`，启用去噪且非线状类时剔除 `< 1.8 px` 的毛边丝带与中空包边环，返回 `filtered_ribbon_count`。
2. **像素坐标系下三阶段亚像素级轮廓平滑**（`smooth_and_simplify_pixel_geometry`）：
   - 第一步：轻抽稀 `simplify(0.75, preserve_topology=True)` 消除 1 px 阶梯折点。
   - 第二步：对每个 Polygon 外环与内环执行短倒角还原（`_snap_chamfered_corners`，无损恢复 5×5 圆盘开运算削去的 1 px 建筑直角倒角，正确处理首尾环绕对）+ 锁定夹角 `< 125°` 且两侧边长均 `> 3 px` 的尖锐拐点 + **2 轮等弧长截断 Taubin 平滑**（`lam=0.5, mu=-0.53, max_step=2.5 px`），确保长直边与短边相邻时不拉偏拐点；若极端细线平滑坍缩（`< 25%` 面积）则回退至预抽稀结果。
   - 第三步：按 `simplify_px`（默认调整为 `1.1`）执行最终保拓扑抽稀与 `make_valid` 合法化；关闭 `smooth_contour` 时仅执行最终抽稀。
3. **强化单值 `label_map` 互斥**：
   - 在 `sieve` 后按各类像素数**降序**排列，先将各类的开运算核心互斥写入全零 `cleaned`（`cleaned[(cleaned == 0) & core] = cid`），再按主类优先做非侵占 3×3 闭运算补 1 px 细缝，彻底杜绝多类边界互相重叠产生双线。
4. **前端默认参数与开关**：
   - `GeorefVectorizeConfig` 新增 `smooth_contour?: boolean`；`DEFAULT_VECTORIZE_SIMPLIFY_PX = 1.1`；`useGeorefVectorize` 新增 `smoothContour`（默认 `true`），`GeorefVectorizeWorkbench.vue` 高级设置区暴露「轮廓平滑」勾选框并把 `simplifyPx` `step` 调整为 `0.1`，补齐 `zh-CN`/`en-US` 双语文案。

### 7.3 验收指标
- 合成 1–2 px 抗锯齿包边 GeoTIFF：默认去噪下零包边鬼影、要素互不重叠、全部合法 RFC 7946。
- 合成 45° 斜边、圆形地物与正交建筑：顶点数显著精简、密集 90° 短边台阶降为 0、斜边与圆形面积误差 `< 3%`、正交建筑维持 4 顶点且面积误差 `< 0.5%`。
- 道路/线状类豁免开运算与条带过滤；全量后端 `pytest`、前端 `typecheck`/`eslint`/`vitest`/`build` 及仓内一致性与包体积门禁全部通过。

### 7.4 优化前后量化对比与验证结果（已回填）

#### 合成场景量化对比（`EPSG:3857`，1 m/px）
| 场景 | 原始输出（无清洗/无平滑） | 旧管线（`sieve + close3x3` + 裸 `simplify=1.0`） | 新管线（5×5 圆盘开运算 + 条带过滤 + 锁角 Taubin + `simplify=1.1`） |
| --- | --- | --- | --- |
| 1–2 px 抗锯齿包边场景 | 5 要素（含包边鬼影） | 5 要素（**3 个鬼影条带**） | **2 要素（0 个鬼影条带，无重叠）** |
| 45° 斜边三角形 `tri45` | 142 顶点 / 141 处 90° 台阶 | 4 顶点 / 1 处 90° 台阶 / 误差 0.00% | **5 顶点 / 0 处 90° 台阶 / 误差 0.62%** |
| 圆形地物 `circle_r32` | 156 顶点 / 156 处 90° 台阶 | 24 顶点 / 0 处 90° 台阶 / 误差 1.06% | **16 顶点 / 0 处 90° 台阶 / 误差 1.72%** |
| S 形弯曲河道 `river_sbend` | 334 顶点 / 334 处 90° 台阶 | 33 顶点 / 1 处 90° 台阶 / 误差 0.68% | **23 顶点 / 0 处 90° 台阶 / 误差 0.41%** |
| 正交建筑 `rect_35x40` | 4 顶点 / 0 处 90° 台阶 | 4 顶点 / 0 处 90° 台阶 / 误差 0.00% | **4 顶点 / 0 处 90° 台阶 / 误差 0.00%** |

#### Automated Verified
- **后端全量测试**：`cd backend; uv run pytest -q` → `757 passed, 4 warnings, 24 subtests passed in 9.31s`（含新增 4 项抗锯齿包边消除、条带过滤与道路豁免、45° 斜边与圆形平滑精度、单值互斥防双线回归测试）。
- **前端全量校验与构建**：
  - `cd frontend; npm run typecheck` → 通过（exit 0）
  - `cd frontend; npx eslint src --max-warnings=0` → 通过（exit 0）
  - `cd frontend; npx vitest run` → `Test Files 176 passed (176), Tests 1170 passed (1170) in 12.05s`
  - `cd frontend; npm run build` → 通过（`GeorefStudio` 69.46 kB / gzip 19.40 kB；`HomeView` 681.45 kB / gzip 213.24 kB）
- **仓内一致性与包体积门禁**：
  - `CheckStructureTree.py --quiet` → 1036/1036，0 漂移
  - `CheckDocumentation.py --quiet` → 后端 200/200，TODO 46/46，0 漂移
  - `CheckConfigRegistry.py -q` → 通过
  - `CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `CheckVueParadigm.py frontend/src` → 90 个范式化组件全部通过
  - `CheckUiConventions.py` → `z-index=0`、`<select>=0`、`<svg>=12/12`、`hex=172/172`（零回退）
  - `CheckArchGuardrails.py --quiet` → FE SCC=0、BE SCC=0、barrels=7/7、inlineVue>150=0、TS>700=23/23、PY>850=2/2
  - `CheckBundleBudget.py` → **PASS**（`home_view_gzip_kb 205.25 kB` vs 基线 `205.34 kB` `-0.09`、`entry_closure_gzip_kb 85.26 kB` vs `85.27 kB` `-0.01`）

#### Needs Real-Device / Manual Verification
- 使用真实高德纠偏底图 GeoTIFF 在浏览器中复验：① 绿地、河道、建筑外圈是否彻底消除 1–2 px 抗锯齿包边鬼影；② 河道与绿地弯道是否丝滑且建筑直角依然利落；③ 高级设置中切换「轮廓平滑」开关与 `simplify_px=1.1`（`step=0.1`）的实际视觉对比与表单校验表现；④ 亮/暗色主题与移动端触控区检查。

---

## 八、真实高德样本对标学习与二次精调（2026-12-25）

### 8.1 真实 2225×2226 高德样本对标发现
基于 `Docs/Demo/geimini_tif_extract.md` 与桌面样本 `本地高德纠偏_2026-11-27_15-36-59.tif`（2225×2226，`EPSG:3857`，~0.49 m/px）及参考产物 `本地高德纠偏_2026-11-27_地物提取_WGS84.geojson`（128 要素）的对标分析：
- **空间对齐优势（保留我方 GDAL 方案）**：参考产物坐标 93.1%–97.7% 落在整数像素格点上（典型 OpenCV `cv2.findContours` 像素中心语义），相对我方 GDAL Pixel-is-Area（像素左上角语义）整体向左上偏移 `0.5 px`、宽高缩水 `1.0 px`。我方建筑对齐后中位 Hausdorff 仅 `1.59 px`，锐利直角数从参考的 `164` 提升至 `331`，`< 3 px` 短毛刺边从 `174` 降至 `20`。
- **精度与完整性**：使用纯净主色板时，全四类要素数 `128 / 128` 精准对齐，逐类 IoU 达 `96.4%–98.6%`（`water 97.1%`、`green 98.6%`、`sports 98.1%`、`building 96.5%`）。

### 8.2 三项实测经验教训与改进方案
1. **教训 1 — 抗锯齿过渡色污染主色色卡**：旧版 `_extract_palette` 对全像元采样，把 1–2 px 抗锯齿混合色（`#d0e5b6` / `#dceae1` / `#d7e8cc`）混入 Top-12 色卡；未勾选时还会以竞争背景身份抢占真实绿地边界（`12,469 px`）。
   - **改进**：在 `_extract_palette` 中引入 **8 邻域局部平坦度门禁**（`max_diff <= 6`），仅对内部平坦填色像素聚类主色；设置 `_PALETTE_FLAT_MIN_RATIO = 0.15` 与 `_PALETTE_FLAT_MIN_SAMPLES = 32` 自动回退全像元采样，兼顾高频纹理航拍/卫星影像。
2. **教训 2 — `keep_holes=True` 未滤除细碎内部噪点孔洞**：当容差收紧至 `14.0` 时，运动场白色分道线会击穿出 `43` 个细小噪点内环（参考产物为 `0`）。
   - **改进**：在 `vectorize_geometry.py` 新增 `filter_small_holes(geom_px, min_hole_px_area)`，在 `morph_clean=True` 且 `keep_holes=True` 时按 `min_area_m2` 折算的像素面积阈值剔除碎孔洞，完整保留真实建筑天井与绿地空地。
3. **教训 3 — 缺少可读顺序 `id`**：参考产物为要素生成 `water_001`、`building_001` 等顺序 `id`，便于属性表查看与 CSV 导出定位。
   - **改进**：在 `vectorize_engine.py` 输出的 `properties` 中补充 `"id": f"{meta['class']}_{seq:03d}"`（保留全部既有字段）。

### 8.3 复验结果（已回填）

#### Automated Verified
- **后端全量测试**：`cd backend; uv run pytest -q` → `759 passed, 4 warnings, 24 subtests passed in 8.98s`（含新增 2 项回归测试：`test_palette_filters_antialiased_transition_halos`、`test_small_noise_pinholes_filtered_while_real_courtyards_kept`）。
- **真实 2225×2226 高德样本只读复验**：
  - 自动主色提取仅输出 9 个纯净内部填色（`#dce9ef`/`#cfe8a7`/`#fcf9f2`/`#eff0eb`/`#add2ff`/`#e9c2bd`/`#a5dfb9`/`#edf0dd`/`#efe2cf`），完全清除 `#d0e5b6`/`#dceae1`/`#d7e8cc` 过渡幽灵色，自动推导背景为 `['#dce9ef', '#fcf9f2', '#efe2cf']`。
  - `tol=22.0`：`128 / 128` 要素，逐类 IoU：`water 97.12%`、`green 97.87%`、`sports 98.07%`（`0` 孔洞）、`building 96.48%`（`12/12` 孔洞）。
  - `tol=14.0`：`128 / 128` 要素，逐类 IoU：`water 97.85%`、`green 98.38%`、`sports 98.52%`（噪点孔洞从 `43` 降至 **`0`**）、`building 96.53%`（`12/12` 孔洞）。
  - 要素 `properties["id"]` 按类递增生成：`['building_001', 'building_002', 'building_003', 'green_001', 'green_002', ...]`。
- **仓内一致性门禁**：`CheckStructureTree.py`（1036/1036）、`CheckDocumentation.py`（后端 200/200、TODO 46/46）、`CheckConfigRegistry.py`、`CheckArchGuardrails.py`（`SCC=0`, `PY>850=2/2`）全部通过。

#### Needs Real-Device / Manual Verification
- 前端浏览器上传桌面 `本地高德纠偏_2026-11-27_15-36-59.tif` 后，目视核对自动主色色卡（仅 9 色无过渡色）、提取后地图渲染边缘平滑度、属性表 `id` 展示与孔洞保留表现。

---

## 九、架构文档同步记录（2026-12-25）

- 已全面升级现行主架构文档 [`Docs/Architecture/ai-image-georeference-reconstruction.md`](../../../Architecture/ai-image-georeference-reconstruction.md)（7 端点契约、6 条矢量化数学不变量、Mermaid 架构图/管线图/时序图、高德真实样本对标表、前端唯一值分色回流与包体积/Vue getter 约束、安全矩阵与代码索引）。
- 已同步更新 [`Docs/Guide/project-structure.md`](../../../Guide/project-structure.md)（架构文档摘要与 `2026-12-25/` 日志篇数 `18 → 19`）、[`Docs/Architecture/unified-data-import-pipeline.md`](../../../Architecture/unified-data-import-pipeline.md)（矢量化 GeoJSON `ImportIntake` 回流说明）与 [`Docs/Architecture/download-service.md`](../../../Architecture/download-service.md)（完整 CORS 暴露头指向说明）。

---

## 十、去除矢量化 GeoJSON 默认透明效果（2026-12-25）

- **改动**：按用户要求保留原类别色值（`fillColor` / `strokeColor` 不变），移除 `frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts` 中 `buildVectorizedPresentation()` 的全部半透明配置：
  - `renderer.values[i].symbol`：`fillOpacity: 0.48 → 1`、`strokeOpacity: 0.95 → 1`；
  - `renderer.defaultSymbol`：`fillOpacity: 0.45 → 1`、`strokeOpacity: 0.9 → 1`。
- **同步**：更新 `frontend/tests/georef/georefVectorizeWorkflow.test.ts` 断言及 `Docs/Architecture/ai-image-georeference-reconstruction.md` §6.4 说明。
- **验证（Automated Verified）**：`npm run typecheck`、变更文件 `eslint --max-warnings=0`、`npx vitest run tests/georef/`（6 files / 26 tests passed）、`npm run build`、`CheckBundleBudget.py`（PASS，`home_view_gzip_kb 205.25 kB`）全部通过。
