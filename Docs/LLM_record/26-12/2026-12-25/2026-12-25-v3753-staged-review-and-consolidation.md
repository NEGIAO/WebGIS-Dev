# V3.7.53 暂存区三路并行 Code Review、缺陷修复、Landing 文案同步与版本归并日志

- **日期与时间**：2026-12-25（UTC+8）
- **目标版本**：`V3.7.53`（将 HEAD `V3.7.52` `b9a0d197b` 后暂存区的 72 个文件按三大主题审查修复后归并为唯一正式版本）
- **状态**：已完成修复、文档版本归并、全量测试与门禁验证

---

## 1. 任务目标与验收标准

### 1.1 任务背景
当前 Git 暂存区包含 72 个变更文件（`+9683 / -1422`），覆盖三个主题：
1. **Security & Quality 优化**：CodeQL 305 条残留告警清理（28 处 `py/log-injection` 调用点清洗、CodeQL 默认安全套件与 `paths-ignore` 配置、误报注释）与 Pillow Dependabot `#188`（`CVE-2026-137940`）可达性审计与解码入口加固。
2. **AI 影像重建闭环（Raster-to-Vector & 自动分色回流）**：新增 `/api/georef/vectorize/inspect` 与 `/api/georef/vectorize`、5×5 圆盘去鬼影与锁角 Taubin 平滑、前端 `GeorefVectorizeWorkbench` 与 GeoJSON 唯一值分色回流地图/TOC；同时按用户要求同步更新 Landing 首页 AI 影像地理重建说明文字。
3. **建筑数据抓取逻辑优化与拓扑处理**：新增零依赖共享平面几何内核 `planarRing.ts` / `planarBoolean.ts` 与高德整数格网拓扑 `amap/topology.ts`，重构高德/天地图/腾讯三源抓取与拓扑管线。

### 1.2 验收标准
1. 修复三路并行 Code Review 检出的全部实质 P1/P2 缺陷与高价值 P3 边界问题，并补充对应回归测试。
2. 同步 Landing 首页中英文说明文案（`frontend/src/locales/core/{zh-CN,en-US}.ts`）与 `README.md` 特色说明，体现 AI 影像地理重建全闭环能力，同时不破坏 Hero 卡片布局与首屏包体积预算。
3. 将暂存区零散版本号（`CHANGELOG` 误增 `V3.7.54`、`README` 停留在 `V3.7.52`）统一收口为唯一版本 `V3.7.53`，并补齐 `Docs/Guide/project-structure.md` 日志索引。
4. 保留用户既有暂存文件，不做无保护丢弃（`Docs/Demo/geimini_tif_extract.md` 归入「待用户确认」交由用户决定去留）；严禁 `git push`。
5. 后端全量 `pytest`、前端 `typecheck` / `eslint --max-warnings=0` / `vitest` / `build`、仓库 9 项一致性与包体积门禁及 HF Space 红线扫描全部通过。

---

## 2. 三路并行 Code Review 根因与影响模块分析

### 2.1 第一部分：Security & Quality 优化
| 级别 | 模块与位置 | 缺陷与根因 |
|---|---|---|
| **P1** | `backend/domains/tiles/georef/router.py:480-500`<br>`vectorize_engine.py:242-272` | `/vectorize/inspect` 免限频接收最大 64 MB 上传并在获取全局 `_GEOREF_SEMAPHORE` 前缓冲全量字节，且信号量无超时控制；`_load_geotiff_source` 允许 `float64`/`complex128` 一次性三波段全量读取（`8192×8192` 可放大至 ~3 GB 峰值内存）。 |
| **P1** | `router.py:517`、`georef_engine.py:679`、`vectorize_engine.py:210,323,588`、`email_avatar.py:229` | 新增路由直接记录原始 `ValidationError`（含用户输入 `\r\n`）及未清洗 PNG 块类型 / CRS 异常 / 邮箱域名，新引入 `py/log-injection` 回归。 |
| **P1** | `router.py:536,543` | `X-Georef-Vectorize-Classes` 对最多 16 类 64 字中文名执行 `quote(..., safe="")` 无长度上限，最坏超 12 KB，可能触发 Nginx / HF Space 代理 502。 |
| **P2** | `backend/tests/test_georef_pillow_hardening.py:135,173` | `_probe_zoom_valid` 的 `except Exception: pass` 吞掉 `AssertionError`，导致 `fail_getextrema` 断言恒真；TIFF 直调测试缺 `match=` 无法区分白名单拒绝与缺元数据报错。 |
| **P2** | `backend/core/log_sanitizer.py:8-16` | 未转义 `\x1b`（ANSI ESC）、`\x85`（NEL）、`\x0b`/`\x0c`/`\x00` 等控制字符；参数注解 `text: str` 与调用点传入 `Exception`/`None`/`dict` 不一致。 |
| **P2** | `backend/domains/tiles/georef/router.py:170` | `_read_embedded_metadata` 未显式校验 `width/height <= MAX_IMAGE_EDGE`，落在 1×–2× `MAX_IMAGE_PIXELS` 告警区间（如 `9000×9000`）的图片仅发警告而未立即拒收。 |
| **P2** | `backend/domains/tiles/download/download.py:261,451` | 直接记录 `payload.tile_url_template[:50]` 可能泄露前 50 字符内的查询参数密钥（如 `?tk=`/`?key=`），应复用 `_redact_url_for_log`。 |
| **P3** | `.github/workflows/codeql.yml`、`OAuthCallbackView.ts:146` | workflow `paths` 未排除 `!backend/tests/**`；`OAuthCallbackView` 跳转守卫补充 `!redirect.startsWith('//')` 纵深防御。 |

### 2.2 第二部分：AI 影像重建闭环与 Landing 首页同步
| 级别 | 模块与位置 | 缺陷与根因 |
|---|---|---|
| **P1** | `backend/domains/tiles/georef/vectorize_engine.py:134-147,199-225` | ① `_band_to_uint8` 对常值 `uint16`/`float32` 透明波段（如全 `65535`/`1.0`）因 `hi <= lo` 输出全 `0`，导致 100% 不透明 16-bit/float RGBA GeoTIFF 误判全透明、提取 0 要素；② `nodata` 哨兵值（如 `-9999`）在掩膜前参与拉伸压扁有效色域；③ 1 波段调色板 GeoTIFF 忽略 `ds.colormap(1)` 退化为灰度黑块。 |
| **P1** | `frontend/src/domains/common/data-import/composables/useGeorefRestore.ts:87-101` | 切模式 `raster → vectorize → vector/model3d` 时因 `previous === 'vectorize'` 提前返回，残留跨类型 `editedFile` 并允许误投错误端点。 |
| **P1** | `frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts:154-166` | 合并后拆分色卡用 `groups.length + 1` 生成 `classId`，会与既有 `class_N` 冲突，导致要素 `id` 重复、地图分色规则丢失。 |
| **P2** | `vectorize_engine.py:150-160` | 旋转/剪切仿射 GeoTIFF 仅变换两角点，导致 `bbox_4326` 退化；应改用 `rasterio.transform.array_bounds`。 |
| **P2** | `vectorize_geometry.py:47-52` | `is_linear_class` 仅对 `class_id` 检查英文道路词，英文界面用户在色卡输入 `"Road"`/`"Street"` 时无法触发线状豁免。 |
| **P2** | `useGeorefVectorize.ts:401-428` | `featureCount === 0` 时仍下载空文件并同时弹出「成功」与底层导入「无有效数据」失败 toast。 |
| **P2** | `vectorize_geometry.py:173-197` | `filter_thin_ribbons` 仅判 `area / perim < 1.8`，误杀 `6×6`–`7×7 px` 紧凑小型实体；应结合 Polsby-Popper 紧致度（`< 0.35`）仅剔除细长丝带与中空包边环。 |
| **P2** | `frontend/src/app/composables/useHomePanels.ts:202-205` | 若用户在面板打开期间切到 3D，回注/矢量化完成后静默向隐藏 2D OL 容器导入并 `fit` 0×0 视口；应切回 2D 并刷新容器尺寸。 |
| **P2** | `Docs/Demo/geimini_tif_extract.md` | 误放于 `Docs/Demo/` 的原始提示词文件（不删用户既有暂存文件，于交付报告明确提示待用户决定去留）。 |
| **P3** | `vectorize_geometry.py:314`、`georefVectorizeUtils.ts:190`、`useGeorefVectorize.ts:227,346`、`GeorefVectorizeWorkbench.vue`、`router.py:4`、`api/georef.ts:3` | Taubin 平滑孔洞非法时回退原内环而非丢弃；清空容差输入框不误钳为 `1` 且 `min_area_m2 <= 1e8`；`loadFromRestoredRaster` 清理旧 sidecar 并补 `AbortSignal`；触控/焦点可访问性微调与模块注释对齐 7 端点。 |
| **需求项** | `frontend/src/locales/core/{zh-CN,en-US}.ts`、`README.md` | Landing 首页 `feature12Desc` 仍停留在「GeoTIFF 坐标回注」，未体现「GeoTIFF/AI 分类图与透明底 PNG 一键矢量化为 RFC 7946 GeoJSON 并自动分色回流地图与 TOC」闭环。 |

### 2.3 第三部分：建筑数据抓取逻辑优化与拓扑处理
| 级别 | 模块与位置 | 缺陷与根因 |
|---|---|---|
| **P1** | `frontend/src/domains/common/data-import/parsers/topology/planarBoolean.ts:369-477` | `clipRingHalfPlane` 在 `inA !== inB` 后因 `Math.abs(den) <= eps` 执行 `continue`，产生奇数交点与 `entryKey=-1`，在追踪阶段触发 `TypeError`；同时 `t=1` 1-ULP 浮点漂移会绕过 SoS `slope` 决胜排序。 |
| **P1** | `planarBoolean.ts:136-137,220-222,519-533`、`planarRing.ts:309` | `planarOp` 内硬编码 `d = Math.min(1e-3, ...)`、`span >= 1`、`keyQ <= 1e6` 及 `isRingSimple` 的 `q = Math.max(eps, 1e-6)` 在 WGS-84 度尺度（`amap/clip.ts` 调用 `clipPolygonToRect`）下对应 11 cm–111 m，导致带洞真实建筑/水系裁剪被静默丢弃或错判非简单环。 |
| **P1** | `planarRing.ts:633-634` | `polygonsStrictlyOverlap` 仅取外环 `interiorPointOfRing(poly[0])` 探测，对「孔洞内独立岛屿」误报重叠（假阳性），对「完全重合的带洞多边形」漏报重叠（假阴性）。 |
| **P1** | `planarBoolean.ts:221`、`amap/topology.ts`、`tencentBuildingFetcher.ts`、`tdt/topology/{rings,builders}.ts` | `planarOp` 内部点测缺 bbox 剪枝呈 $\Theta(E^2)$；`stitchAmapRegions` 缺顶点数保护；三源近重复/LOD/重叠审计与 DSU 均为无剪枝 $O(N^2)$，密集城区易卡死浏览器主线程。 |
| **P2** | `planarRing.ts:38-44,246,497-519`、`planarBoolean.ts:117-129` | 外环退化时未中止多边形，导致内洞被提升为外环（且保留 CW 绕向）；`NaN <= areaEps` 为 `false` 漏过非有限坐标；`closeRing`/`normalizeWgsPolygons` 未强制闭合点精确等于首点。 |
| **P2** | `planarBoolean.ts:180-218` | `pKey` 量化半格边界可能把同一交点的两侧重建分到相邻格并丢弃微边，导致环断裂；需引入 3×3 邻格容差归并。 |
| **P2** | `tdtBuildingTopology.ts:174-187` | 跨缝 Union 面积守恒仅用 `maxArea * 0.99 - 1` 而未区分 `hasOverlap`，半边丢失时未回退。 |
| **P2** | `amap/topology.ts:457,495-501` | `stitchAmapRegions` 未兼容缺失 `layer_tile` 且未回填邻片 `name`/`uid`。 |
| **P2** | `amapBuildingFetcher.ts:293,390-411`、`tencentBuildingFetcher.ts:397` | `amapBuildingFetcher` `gunzipPacket` 缺背压与 `.catch()`、帧读缺 `off + 4 <= buf.length` 与 gzip 魔数检查；两处 `sleep` 未响应 `AbortSignal`。 |
| **P3** | `amap/decode.ts`、`amap/topology.ts:544`、`tencentBuildingFetcher.ts:339,364` | 补齐 `AmapVectorFeature` 的 `MultiLineString`/`MultiPolygon` 类型联合；对齐 `stats.overlap` 与实际 `_topo_overlap` 打标计数；腾讯 `height` 补有限数守卫。 |

---

## 3. 选定方案与并行实施拆分

为确保无文件冲突且保持文件行数与包体积均低于仓库门禁，按互不重叠的文件集合拆分为三路并行修改：
- **Lane A（后端 Security & Quality + Georef 引擎/路由与测试）**：
  - `backend/core/log_sanitizer.py`
  - `backend/api/auth/email_avatar.py`
  - `backend/domains/tiles/download/download.py`
  - `backend/domains/tiles/georef/{throttle.py,georef_engine.py,router.py,vectorize_engine.py,vectorize_geometry.py}`
  - `.github/workflows/codeql.yml`
  - `backend/tests/{test_log_sanitizer.py,test_georef_pillow_hardening.py,test_georef_vectorize.py}`
- **Lane B（前端 Georef 闭环 + Landing 首页文案 + OAuth 跳转微调与测试）**：
  - `frontend/src/api/georef.ts`
  - `frontend/src/app/OAuthCallbackView.ts`
  - `frontend/src/app/composables/useHomePanels.ts`
  - `frontend/src/domains/common/data-import/{utils/georefVectorizeUtils.ts,composables/useGeorefRestore.ts,composables/useGeorefVectorize.ts,components/GeorefVectorizeWorkbench.vue}`
  - `frontend/src/locales/core/{zh-CN.ts,en-US.ts}`（Landing `feature12Desc` 同步闭环文案）
  - `frontend/src/locales/{zh-CN,en-US}/misc.ts`
  - `frontend/tests/georef/georefVectorizeWorkflow.test.ts`
- **Lane C（前端建筑抓取与平面拓扑引擎及测试）**：
  - `frontend/src/domains/common/data-import/parsers/topology/{planarRing.ts,planarBoolean.ts}`（保持 `planarRing.ts <= 700` 行、`planarBoolean.ts <= 700` 行）
  - `frontend/src/domains/common/data-import/parsers/amap/{topology.ts,decode.ts}`
  - `frontend/src/domains/common/data-import/parsers/{amapBuildingFetcher.ts,tencentBuildingFetcher.ts,tdtBuildingTopology.ts}`
  - `frontend/src/domains/common/data-import/parsers/tdt/topology/{rings.ts,builders.ts}`
  - `frontend/tests/{data-import/amapVectorFetcher.test.ts,data-import/tencentBuildingFetcher.test.ts,tdt/tdtVectorTopology.test.ts}`
- **主控收口（版本、文档与全量门禁验证）**：
  - `README.md`、`Docs/README_EN.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`
  - 运行全量后端 `pytest`、前端 `typecheck`/`eslint`/`vitest`/`build`、9 项门禁与 HF 红线扫描，回填实测结果。

---

## 4. 改动文件清单（已回填）

### 4.1 后端（Lane A：安全、限流、日志清洗、矢量化引擎与测试）
- `.github/workflows/codeql.yml`（`push`/`pull_request` `paths` 补齐 `'!backend/tests/**'`）
- `backend/core/log_sanitizer.py`（入参类型放宽为 `object`；补齐 `\x1b`/`\x85`/`\x0b`/`\x0c`/`\x00` 等控制字符转义，并同步覆盖 `formatException`）
- `backend/api/auth/email_avatar.py`（Gravatar 异常日志 `domain`/`exc` 显式接入 `sanitize_log_text`）
- `backend/domains/tiles/download/download.py`（2 处日志模板截断改为 `_redact_url_for_log(payload.tile_url_template)[:80]`，同步脱敏密钥与防注入）
- `backend/domains/tiles/georef/throttle.py`（`try_acquire` 增可选 `max_requests`，向后兼容）
- `backend/domains/tiles/georef/georef_engine.py`（截断/解码告警 `truncation_detail` 等显式接入 `sanitize_log_text`）
- `backend/domains/tiles/georef/router.py`（补 7 端点注释；`_read_embedded_metadata` 补 `MAX_IMAGE_EDGE` 尺寸拒收；`/vectorize/inspect` 接独立 2× 预检限流；6 个重算端点信号量接 15 s 超时→503；`ValidationError` 日志清洗；`X-Georef-Vectorize-Classes` 限长 `<= 3072` 字节）
- `backend/domains/tiles/georef/vectorize_engine.py`（拒绝复数波段；前置 `dataset_mask` 屏蔽 `nodata` 拉伸污染；支持 1 波段调色板 `colormap` 256×4 LUT；逐波段读取压降峰值内存；修复 `uint16`/浮点全不透明 Alpha 塌陷；改用 `array_bounds` 修复旋转 GeoTIFF `bbox_4326`；日志异常清洗）
- `backend/domains/tiles/georef/vectorize_geometry.py`（英文道路名 `class_cn` 豁免；`filter_thin_ribbons` 结合 Polsby-Popper 紧致度 `< 0.35` 保留紧凑小方体；Taubin 平滑内环非法回退原内环）
- `backend/tests/test_georef_pillow_hardening.py`、`backend/tests/test_log_sanitizer.py`、`backend/tests/test_georef_vectorize.py`（修复恒真断言并新增全部回归用例）

### 4.2 前端 Georef 闭环、Landing 文案与 OAuth 加固（Lane B）
- `frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`（更新 Landing 首页 `landing.feature12Desc` 为 AI 影像地理重建全闭环说明，兼顾 Hero 卡片版面与首屏包体积预算）
- `frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`（新增对称 `georef.vectorizeEmptyWarning`）
- `frontend/src/api/georef.ts`（对齐 7 端点注释，`apiGeorefVectorize` 新增可选 `AbortSignal`）
- `frontend/src/app/OAuthCallbackView.ts`（跳转守卫收紧为 `redirect.startsWith('/') && !redirect.startsWith('//')`）
- `frontend/src/app/composables/useHomePanels.ts`（`handleGeorefRestored` 在 3D 模式下自动切回 2D OL 并刷新尺寸后再导入，零新增静态依赖）
- `frontend/src/domains/common/data-import/composables/useGeorefRestore.ts`（跟踪 `lastNonVectorizeMode`，修复 `A → vectorize → B` 残留跨类型 `editedFile`）
- `frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts`（`splitColorFromGroup` 分配最小未占用 `class_N`；`buildVectorizeConfigPayload` 去重 `class_id`、修复空串容差回退默认 `22` 并钳制 `min_area_m2 <= 1e8`）
- `frontend/src/domains/common/data-import/composables/useGeorefVectorize.ts`（`featureCount === 0` 跳过下载与入图仅警告；`loadFromRestoredRaster` 清理旧 sidecar；补 `AbortController` 与 `dispose()` 取消）
- `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue`（补齐 `:focus-visible` 与 `@media (pointer: coarse)` 触控热区）
- `frontend/tests/georef/georefVectorizeWorkflow.test.ts`（新增 4 项闭环回归测试）

### 4.3 前端建筑抓取与共享平面拓扑内核（Lane C）
- `frontend/src/domains/common/data-import/parsers/topology/planarRing.ts`（668 行 `<= 700`：修复 `isRingSimple` WGS-84 网格尺度；新增孔感知 `interiorPointOfPoly` 修复孔内岛假阳性与同洞重合假阴性；`closeRing`/`sanitizeRing`/`normalizeWgsPolygons` 阻断外环退化提升内洞、`NaN` 透传与闭合点漂移；`insideUnionPolys` 支持 bbox 剪枝）
- `frontend/src/domains/common/data-import/parsers/topology/planarBoolean.ts`（584 行 `<= 700`：修复 `clipRingHalfPlane` 死区跳过崩溃与 `t=1` 1-ULP SoS 漂移；修复 `planarOp` WGS-84 尺度 `span`/`keyQ`/`d`、外环退化中止、bbox 剪枝与 3×3 邻格交点归并；新增 `clipPolygonToRect` 内部快路径）
- `frontend/src/domains/common/data-import/parsers/amap/topology.ts`、`amap/decode.ts`、`amapBuildingFetcher.ts`（1D x-sweep 加速；`stitchAmapRegions` 顶点数保护、瓦片判重与元数据回填；`stats.overlap` 对齐打标数；补 `MultiLineString`/`MultiPolygon` 类型；`Blob.stream()` 解压与帧长/gzip 魔数校验；可中止 `sleep`）
- `frontend/src/domains/common/data-import/parsers/tdtBuildingTopology.ts`、`tdt/topology/rings.ts`、`tdt/topology/builders.ts`（补 `hasOverlap` 守卫与 1D x-sweep 加速）
- `frontend/src/domains/common/data-import/parsers/tencentBuildingFetcher.ts`（1D x-sweep 加速、可中止 `sleep`、有限 `height` 守卫、`stats.overlap` 对齐打标数）
- `frontend/tests/data-import/amapVectorFetcher.test.ts`、`frontend/tests/data-import/tencentBuildingFetcher.test.ts`、`frontend/tests/tdt/tdtVectorTopology.test.ts`（新增全部拓扑与抓取回归用例）

### 4.4 版本与文档收口（`V3.7.53`）
- `README.md`（同步三处版本至 `V3.7.53`，保持版本演进表恒定 3 行；同步特色表与预览说明的 AI 影像地理重建闭环文案）
- `Docs/README_EN.md`（Highlights 补充 AI 影像地理重建闭环条目）
- `Docs/Guide/CHANGELOG.md`（合并暂存区三大部分与本次 Code Review 修复为唯一顶部条目 `V3.7.53`）
- `Docs/Architecture/ai-image-georeference-reconstruction.md`（同步预检独立限流、15 s 信号量超时→503、响应头 3072 B 限长与 2D 兜底切回说明）
- `Docs/Guide/project-structure.md`（登记 `2026-12-25-vector-tile-topology-upgrade.md` 与本日志，`2026-12-25/` 更新为 21 篇）
- `Docs/LLM_record/26-12/2026-12-25/2026-12-25-v3753-staged-review-and-consolidation.md`（本日志）

---

## 5. 实测验证结果（已回填）

### 5.1 Automated Verified
- **后端全量测试**（`cd backend; uv run pytest -q`）：**`766 passed, 5 warnings, 24 subtests passed in 10.29s`**（exit 0，较审查前新增 7 项回归测试，覆盖控制字符日志、Pillow 告警区间、16-bit/float32/调色板/旋转/复数 GeoTIFF、响应头限长与预检限流）。
- **后端导入与路由断言**（`cd backend; uv run python scripts/check_app_import.py`）：`[OK] import app 通过（桩三方：无）`、`[OK] 路由断言通过（共 143 条，无 /proxy/* 与 /tiles/* 瓦片中转）`（exit 0）。
- **前端类型检查**（`cd frontend; npm run typecheck`）：`TYPECHECK=0`。
- **前端 ESLint**（`cd frontend; npx eslint src --max-warnings=0`）：`ESLINT=0`（0 errors, 0 warnings）。
- **前端全量单测**（`cd frontend; npx vitest run`）：**`Test Files 177 passed (177), Tests 1201 passed (1201) in 9.19s`**（exit 0，较审查前新增 12 项 Georef 与平面拓扑回归用例）。
- **前端生产构建**（`cd frontend; npm run build`）：`BUILD=0`（built in 8.71s）。
- **前端包体积棘轮门禁**（`python Scripts/CheckBundleBudget.py`）：**PASS**（未修改基线）：
  - `cesium_container_gzip_kb`：`186.02 kB` vs 基线 `186.03 kB`（`-0.01`）
  - `entry_closure_gzip_kb`：`85.25 kB` vs 基线 `85.27 kB`（`-0.02`）
  - `entry_js_gzip_kb`：`23.78 kB` vs 基线 `23.78 kB`（`+0.00`）
  - `home_view_gzip_kb`：`205.28 kB` vs 基线 `205.34 kB`（`-0.06`）
  - `landing_view_gzip_kb`：`13.77 kB` vs 基线 `13.77 kB`（`+0.00`）
- **仓库 8 项一致性门禁**：
  - `CheckStructureTree.py --quiet`：文档条目 `1039(975 唯一)` / 磁盘文件 `1039(975 唯一)` / 漏登记 `0` / 幽灵条目 `0` / 同名计数漂移 `0`（exit 0）
  - `CheckDocumentation.py --quiet`：后端结构树 `200/200` / TODO 索引 `46/46` / 漏登记 `0` / 幽灵条目 `0`（exit 0）
  - `CheckConfigRegistry.py -q`：配置登记门禁全部通过（exit 0）
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`（exit 0）
  - `CheckVueParadigm.py frontend/src`：90 个范式化组件全部通过（exit 0）
  - `CheckUiConventions.py`：`z-index=0`、`<select>=0`、`<svg>=12/12`、`hex=172/172`（exit 0）
  - `CheckVersionConsistency.py`：`OK V3.7.53 · README 三处 + CHANGELOG 一致，版本表 3 行`（exit 0）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（exit 0）
- **YAML 语法与 HF Space 红线自查**：
  - `.github/codeql/codeql-config.yml` & `.github/workflows/codeql.yml`：`YAML-OK`
  - 跟踪文件全量正则扫描：`REDLINE_HITS=38 NON_XRAY=0`（全部为体积云 `maxRayDistance`/`xRay` 已知假阳性），`deploy/.env` `BAD_ENV=[]`。

### 5.2 Needs Real-Device / Manual Verification
- 浏览器实测 Landing 首页亮/暗色与桌面/平板/移动端下 `feature12` Hero 卡文字折行、预览图对齐与中英文切换观感。
- 浏览器联调 `GeorefStudio` 完整闭环（导出 → 栅格回注 → 一键继续矢量化 → 多色/Alpha 分类 → 自动分色回流 OL 地图与 TOC 属性查询，以及 3D 模式下完成回注自动切回 2D）。
- 使用真实高德 / 天地图 Token 与腾讯直连接口实抓密集城区建筑与带洞区域，核对二三维渲染、跨瓦接缝与页面主线程流畅度。
- 真机（含 iOS Safari / `pointer: coarse`）触控目标与横向无溢出复验。
- `Docs/Demo/geimini_tif_extract.md` 去留决策及推送后 GitHub Actions `CodeQL` 与 Security UI 误报手动 Dismiss 复核。

---

## 6. 遗留与风险

- `Docs/Demo/geimini_tif_extract.md` 属于用户暂存的新增提示词文件，按「不无保护丢弃用户既有暂存改动」原则保持不动，由用户在交付报告中确认是否移除。
- 真实浏览器双主题、真机触屏（iOS Safari `pointer: coarse`）及真实底图/三源线上抓包需用户实机验收。
- 严禁执行 `git push`，留待用户审阅推送。
