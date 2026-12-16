# 2026-12-16 高德矢量瓦片全要素提取（五层解析 + WGS-84 纠偏 + 面板分层多选）（过程编号 V3.7.40，并入 V3.7.38）

> **版本归并说明**：按用户指令，HEAD（V3.7.37）之后整批暂存改动统一归并为正式版本 **V3.7.38**；本文过程编号 V3.7.40 仅作追溯，过程日志保留原文件名与正文，正式版本号以根 README 为准。终审已补登记 `VITE_WAYBACK_RESOLVE_URL`（`CheckConfigRegistry.py` 全绿），其余边界修复与门禁结果见 [V3.7.38 终审日志](./2026-12-16-v3738-final-review-and-consolidation.md)。

## 日期与时间

2026-12-16 12:05（UTC+8）

## 任务等级

L2 常规（功能扩展：新增解析器/图层字典、composable 增量 API、面板与文案协同改造；不动目录/依赖/配置架构/DB）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：WebGIS-Dev 高德 tab 只能抓取建筑层（type=3 的 building polygon），无法提取 POI、道路、区域地块与交通设施；高德全要素解析能力只存在于学习笔记仓库 `Pages/Note/resources/amap-full-reverse/amap_vector_fetch.mjs`，未同步到主项目。
- **根本原因**：
  1. 现有 `parsers/amapBuildingFetcher.ts` 是建筑子集实现：只解码 `l.type === 3` 的 `buildings` 容器，只认 `S_SHAPE` 的 `polygon` 与 `mainBuildingHeight`，其余四层（0=poi / 1=road / 2=region / 4=transit）全部丢弃；
  2. 请求侧 `get_tile` 固定 `type: 1`，而高德 z14 瓦片存在双变体：`type=1` 含 road/region/building(+transit)，`type=2` 含 poi(+transit)，单变体永远拿不到 POI；
  3. 输出侧只有建筑单层 FC，缺少与天地图 tab 对齐的「多选图层 → 分层 FC → 分层入库/下载 → 分层结果明细」链路；
  4. 框选裁剪只有「顶点落框内保留」的粗裁剪，跨边界线/面不会裁到 bbox 边缘，且非面要素（点/线）直接被丢弃。
- **受影响模块**：高德抓取链路（新增 `parsers/amap/*` + `amapVectorLayers.ts` + `amapVectorFetcher.ts`、`useAmapBuildingFetch.ts` 增量 API、`BuildingFetchPanel.vue/.ts` 矢量源泛化、中英 locale）。腾讯链路、天地图链路、后端、管理端零触碰。

## 候选方案对比 → 选定方案与理由

1. **原地改造 `amapBuildingFetcher.ts` 为全量**：会破坏既有 `startFetch` 建筑单层契约，回归面大。否决。
2. **新建全量解析模块 + 老文件冻结（选定）**：与天地图 V3.6.15 先例同构——
   - `parsers/amapVectorLayers.ts`：五层字典（poi/road/region/building/transit）+ 选择归一化 + 数据变体映射；
   - `parsers/amap/`：`pbf.ts`（最小 protobuf reader + schema 驱动解码）、`coords.ts`（瓦片内坐标→GCJ-02）、`clip.ts`（WGS-84 bbox 精确裁剪）、`styleMap.ts` + `amapStyleClassMap.json`（官方样式 2.0.2.45 映射：POI 分类 / 区域填色分类 / 样式派生字段）、`decode.ts`（帧+gzip+五层统一出口）、`fetch.ts`（双变体抓取/重试/限速/去重/裁剪/统计）；
   - `parsers/amapVectorFetcher.ts`：对外统一入口（re-export）；
   - `useAmapBuildingFetch.ts` 新增 `selectedLayers / vectorResult / startVectorFetch / buildVectorImportFiles / downloadVectorResult`，老 `startFetch` 零改动；
   - `BuildingFetchPanel` 把「矢量图层多选 + 分层结果/入库/下载」从天地图专属泛化为 `isVectorSource`（天地图/高德共用），腾讯保持建筑单层不变。
3. **样式映射是否纳入**：参考脚本支持可选 `amap_style_class_map.json`（缺文件时退化为几何规则）。选定纳入（仅被懒加载的 BuildingFetchPanel chunk 引入，不增加首屏体积），使 POI 分类、区域水面/绿地/地块分类与样式字段与参考脚本完全一致。

## 影响范围

高德抓取面板（数据源 tab 内的矢量图层多选 UI、估算口径、分层结果明细、分层多文件入库、分层下载）、新增解析模块、`useAmapBuildingFetch` 增量 API、中英 locale 新增/更新文案、前端结构树、README×3、CHANGELOG。无新增配置 key，后端与部署面零改动。

## Mermaid（§2.9：≥3 文件协同，变更前后关系）

```mermaid
flowchart LR
    subgraph BEFORE[现状-仅建筑单层]
        A[bbox/z14/key] --> B[amapBuildingFetcher<br/>type=1 固定变体 / 只解码 type=3]
        B --> C[clipFeaturesToBbox<br/>仅面顶点落框]
        C --> D[单 FC 单 File 入库/下载]
    end
    subgraph AFTER[本次-五层全要素]
        A2[bbox/z14/key<br/>+多选 layers] --> F[amapVectorFetcher.fetchAmapVectorLayers]
        F --> G{数据变体分流}
        G -->|poi| V2[type=2 瓦片]
        G -->|road/region/building/transit| V1[type=1 瓦片]
        V2 & V1 --> H[amap/decode<br/>帧+gzip+protobuf 五层统一出口<br/>+样式映射/键补全/区域分类]
        H --> I[amap/clip<br/>WGS-84 bbox 精确裁剪]
        I --> J[按几何键去重]
        J --> K[每层独立 FC + stats + failures]
        K --> L[面板分层结果明细]
        K --> M[分层多 File 入库 / 分层下载]
    end
    LAY[amapVectorLayers.ts<br/>五层字典+变体映射] -.映射.-> A2
    STY[amapStyleClassMap.json<br/>官方样式映射] -.分类/着色.-> H
    USE[useAmapBuildingFetch.ts<br/>增量 API：startVectorFetch] -.编排.-> F
    PANEL[BuildingFetchPanel.vue/.ts<br/>isVectorSource 泛化] -.UI.-> A2
```

## 修改内容

- 新增 `frontend/src/domains/common/data-import/parsers/amapVectorLayers.ts`：高德五层字典（`poi/road/region/building/transit`）+ 选择归一化 `normalizeAmapLayerSelection` + 数据变体映射 `amapVariantsForLayers` + 面板选项 `amapVectorLayerOptions`。
- 新增 `parsers/amap/` 解析分层（逐函数对齐参考脚本 `amap_vector_fetch.mjs`）：
  - `pbf.ts`：最小 protobuf reader（varint/zigzag/字符串/字节）+ `packedZig`/`packedVarint` + schema 驱动 `decodeMsg`（未知字段按 wire type 兜底为 `fN`，不伪造缺失值）。
  - `coords.ts`：`amapInnerToLngLat` / `path2Coords`（首点绝对 + 逐点 zigzag 差分）/ `amapLngLatToXyz`（等距纬度行格网）。
  - `clip.ts`：WGS-84 bbox 精确裁剪（点保留/跨界线 Liang-Barsky 裁剪可断成 MultiLineString/跨界面 Sutherland-Hodgman 环裁剪，退化面积丢弃）。
  - `styleMap.ts` + `amapStyleClassMap.json`：官方样式 2.0.2.45 映射（mainKey 类别组 / `(mainKey|subKey)` POI 分类 / regionSub 按 zoom 段填色与面类）。
  - `decode.ts`：帧解包（4 字节大端帧长 + 可选 gzip 走 `DecompressionStream` + protobuf `Result→Tile→Layer`）+ 五层 schema + `parseAmapTile` + `layerFeatures`（`resolveKeys` 键补全打标、`regionClassOf` 面类、`propsOf` 全字段属性/`height_m` 别名、GCJ-02→WGS-84 纠偏、点/线/面几何输出、`region_<class>` 过滤）。
  - `fetch.ts`：`fetchAmapVectorLayers` 双变体抓取（poi→type=2、其余→type=1；`web/init` 取 tileVersion；POST `get_tile` 批次 8；auth 4 次重试；OVERSEA_FORBIDDEN 自动切 `access_oversea=1` 并跨变体保持；瓦片间隔 300ms/批次间隔 400ms 可取消）+ 按输入 bbox 精确裁剪 + 跨瓦/跨变体几何键去重 + 分层 FC/stats/failures；`downloadVectorGeoJSON`。
- 新增 `parsers/amapVectorFetcher.ts`：统一入口 re-export（与 `tdtVectorFetcher.ts` 同形）。
- 扩展 `useAmapBuildingFetch.ts`：新增 `selectedLayers`（默认 `['building']`）/`vectorResult`/`startVectorFetch`/`buildVectorImportFiles`/`downloadVectorResult`；`estimateAmapTiles` 支持按选中图层变体数计算瓦片/批次；老 `startFetch` 建筑链路零改动。
- 泛化 `BuildingFetchPanel.vue/.ts`：新增 `isVectorSource`（高德/天地图共用矢量图层多选、分层结果明细、分层多文件入库、分层下载），`vectorCur` 按源桥接矢量状态；高德 tab 标题/副标题/抓取按钮/结果明细/空选集提示切换为矢量源口径，`vectorLayerLabel`/`layerFeatureCount`/多选选项按源取字典。
- 更新中英 locale `search-shell.ts`：改写 `sourceDescAmap` 为全量解析说明，新增 `amapVectorLayers` / `amapVectorLayersEmpty`。
- 新增 `frontend/tests/data-import/amapVectorFetcher.test.ts`：合成 protobuf 瓦片覆盖五层解码、gzip 帧、WGS-84 纠偏、全字段属性/键补全/样式分类、精确裁剪、去重、选择归一化与变体映射（12 用例）。
- 文档：结构树新增 9 个前端文件条目与 3 处注释更新；`project-structure.md` 登记本日志；README 三处升 V3.7.40；CHANGELOG 追加 V3.7.40；TODO 记录存量配置门禁问题。

## 实机反馈修复（2026-12-16 12:10）

- **症状**：用户实机高德抓取时瓦片请求已成功，但面板停在「抓取中 0/0 批，已收 0 要素 0%」，没有解析与导入。
- **根本原因**：`amap/decode.ts` 的 `gunzipPacket` 先 `await writer.write(packet)` / `await writer.close()` 再读 `stream.readable`；`DecompressionStream` 可读侧 HWM 为 0，解压输出超过约 64KB 时 `writer.write` 因背压永不 resolve（实机 pbf 解压后数百 KB 必现；单测小包不触发）。挂起期间 AbortSignal 无法打断，取消按钮同样无效。
- **修复**：改用 `new Blob([packet]).stream().pipeThrough(new DecompressionStream('gzip'))` 再 `new Response(stream).arrayBuffer()`，读写并发流动；同时加固 `amap/pbf.ts`：`skip` 对不支持的 wiretype（3/4）抛错、`msg` 强制每字段至少推进 1 字节，杜绝异常瓦片死循环。
- **验证**：新增 2 条回归（解压输出 200KB 的 gzip 帧、wiretype 3 异常载荷），`amapVectorFetcher.test.ts` 14 passed；`tests/data-import + tests/tdt` 82 passed；`vue-tsc --noEmit` 与 ESLint 通过。

## 修改原因

高德全要素解析与纠偏已在参考脚本 `amap_vector_fetch.mjs` 中验证成熟（五层 schema、双数据变体、官方样式映射、精确裁剪），但主项目高德 tab 仍停留在建筑单层抓取，与天地图 tab 的全量多选能力不一致。本次把参考脚本能力完整移植为浏览器 TypeScript 模块并接入同 tab 面板。

## 解决方案（实施步骤）

1. 先写本日志前半（分析链 + Mermaid），再动代码。
2. 复制 `amap_style_class_map.json` → `parsers/amap/amapStyleClassMap.json`；新建 `amap/pbf.ts`、`amap/coords.ts`、`amap/clip.ts`、`amap/styleMap.ts`、`amap/decode.ts`、`amap/fetch.ts`、`amapVectorLayers.ts`、`amapVectorFetcher.ts`。
3. 扩展 `useAmapBuildingFetch.ts`（增量 API + 估算按变体口径），泛化 `BuildingFetchPanel.vue/.ts` 的矢量源逻辑，补齐中英 locale。
4. 新增 Vitest 回归（合成 protobuf 瓦片全链路解码 / 五层要素提取 / 纠偏 / 裁剪 / 去重 / 键补全与样式分类 / 选择与变体归一）。
5. 更新结构树、README 三处、CHANGELOG、日志回填；运行门禁与类型检查。

## 性能指标

未实测（沙盒无高德 key，无法实机拉取瓦片；解码/裁剪/去重与参考脚本同算法）。样式映射 JSON（86KB）仅随懒加载的 `BuildingFetchPanel` chunk 引入，不进入首屏主包。

## 测试方案

### Agent 已执行

- `npx vitest run tests/data-import/amapVectorFetcher.test.ts`：14 passed（合成 protobuf 瓦片五层全链路解码、gzip 帧、200KB 解压输出大包防背压死锁、wiretype 3 异常载荷防死循环、坐标纠偏参考点、键补全、样式分类、裁剪、去重、选择/变体归一）。
- `npx vitest run tests/data-import tests/tdt`：11 文件 82 passed（含既有导入流水线与天地图拓扑回归）。
- `npx vue-tsc --noEmit`：通过（零错误）。
- `npx eslint`（改动/新增前端文件）：通过（零错误）。
- `python Scripts/CheckStructureTree.py`：通过（文档 908 / 磁盘 908 / 漏登记 0 / 幽灵 0）。
- `python Scripts/CheckVersionConsistency.py --verbose`：通过（README 三处 + CHANGELOG 首条均为 V3.7.40，版本表 3 行）。
- `python Scripts/CheckDocumentation.py`：通过（后端结构树 124/124，TODO 索引 44/0）。
- `python Scripts/CheckConfigRegistry.py`：**未全绿，存量问题**——F2 报 `VITE_WAYBACK_RESOLVE_URL` 未登记 `deploy/.env.example`；经核对来自 V3.7.38 暂存区 `frontend/src/config/publicRuntime.ts` 新增读取，本任务未触碰配置/环境文件，按 Force_command §2.5 记录至 `Docs/TODO/bugfix-optimization-plan.md` 而未顺手修改；其余 B1–B4/F1/F3 均通过。
- 平台红线自查（§11.2 模式串 `git grep` 扫描 backend/deploy/frontend/src/.github）：仅命中已知假阳性 `maxRayDistance`（体积云参数），其余无命中；`deploy/.env` 基线三项无命中。
- 未执行任何 Git 写操作。

### 待用户实机验证

1. 打开建筑/矢量抓取面板切到「高德」tab：应显示「矢量瓦片抓取」标题、五层多选 chips（默认仅 `building` 选中）、固定 z14 与按变体数估算的瓦片/批次。
2. 仅选 `building` 小范围抓取：结果应入库为 `高德矢量_building_z14_*.geojson` 单层，属性含 `height_m`/`name`/`uid`/`mainKey` 等，3D 白模高度仍生效；与老建筑抓取结果范围/栋数大体一致（新路径按框选精确裁剪跨边楼）。
3. 勾选全部五层抓取：进度与结果明细出现 5 行（poi/road/region/building/transit），TOC 出现 5 个分层图层；`poi_class`、`region_class`（water/green/parcel/top/line）、道路 `style_class` 等属性有值；点击下载应逐层导出 5 个 GeoJSON。
4. 勾选 `poi` 单层与 `transit` 单层分别抓取：确认 `type=2` 变体有 POI 数据、`transit` 点/线/面可入库；取消按钮中断后回到 idle；未勾选任何层时抓取按钮禁用并提示。
5. 切回腾讯/天地图 tab：腾讯建筑单层与天地图多选行为应无变化；高德与天地图各自的多选状态互不串值。

## 变更文件清单

- `frontend/src/domains/common/data-import/parsers/amap/pbf.ts`（新增）：protobuf reader + packed 数组 + schema 驱动 decodeMsg。
- `frontend/src/domains/common/data-import/parsers/amap/coords.ts`（新增）：瓦片内坐标→GCJ-02 / path2Coords / 瓦片号换算。
- `frontend/src/domains/common/data-import/parsers/amap/clip.ts`（新增）：WGS-84 bbox 点/线/面精确裁剪。
- `frontend/src/domains/common/data-import/parsers/amap/styleMap.ts`（新增）：官方样式映射访问接口。
- `frontend/src/domains/common/data-import/parsers/amap/amapStyleClassMap.json`（新增）：官方样式 2.0.2.45 映射数据（与参考脚本一致）。
- `frontend/src/domains/common/data-import/parsers/amap/decode.ts`（新增）：帧解包 + 五层 schema + 统一 GeoJSON 出口。
- `frontend/src/domains/common/data-import/parsers/amap/fetch.ts`（新增）：双变体抓取/裁剪/去重/统计 + 下载。
- `frontend/src/domains/common/data-import/parsers/amapVectorLayers.ts`（新增）：五层字典 + 选择归一化 + 变体映射。
- `frontend/src/domains/common/data-import/parsers/amapVectorFetcher.ts`（新增）：全量抓取统一入口 re-export。
- `frontend/src/domains/common/data-import/useAmapBuildingFetch.ts`（修改）：新增全量矢量增量 API 与按变体估算；老建筑链路保留。
- `frontend/src/domains/common/data-import/components/BuildingFetchPanel.vue`（修改）：矢量图层区/标题/按钮/结果明细泛化为矢量源。
- `frontend/src/domains/common/data-import/components/BuildingFetchPanel.ts`（修改）：`isVectorSource`/`vectorCur` 桥接与高德多选分流。
- `frontend/src/locales/zh-CN/search-shell.ts`（修改）：高德全量说明 + 高德矢量图层文案。
- `frontend/src/locales/en-US/search-shell.ts`（修改）：对应英文文案。
- `frontend/tests/data-import/amapVectorFetcher.test.ts`（新增）：14 项解析/纠偏/裁剪/分类/去重/大包解压回归。
- `Docs/Guide/frontend-structure.md`（修改）：新增解析模块条目与注释。
- `Docs/Guide/project-structure.md`（修改）：登记本日志目录与文件。
- `README.md`（修改）：版本号三处升至 V3.7.40（版本表恒定 3 行）。
- `Docs/Guide/CHANGELOG.md`（修改）：追加 V3.7.40 条目。
- `Docs/TODO/bugfix-optimization-plan.md`（修改）：记录存量 `VITE_WAYBACK_RESOLVE_URL` 配置登记缺口。
- `Docs/LLM_record/26-12/2026-12-16/2026-12-16-amap-full-vector-fetch.md`（新增）：本日志。

## 遗留与风险

- 无高德 key 实机抓取：参考脚本的抓取链/变体/限速逻辑按行移植，但真实瓦片体积、浏览器内存与 CORS 行为需用户实机验证。
- 样式映射 JSON 固定为 2.0.2.45 版本（与参考脚本同源）；高德后续样式版本升级需同步更新 JSON。
- 参考脚本支持 `region_<class>` 细分层与 `--bygeom` 输出；本次面板仅暴露五个顶层图层（region 要素仍带 `region_class`/`region_class2` 属性可供筛选），`layerFeatures` 已保留 `region_<class>` 能力供后续扩展。
- `CheckConfigRegistry.py` 存量 F2（`VITE_WAYBACK_RESOLVE_URL`）不属于本任务范围，已记入 TODO。
- 高德老建筑抓取 `startFetch` 保留但面板已不再走该路径（统一走全量矢量 `startVectorFetch`）；外部若有调用仍可用。
