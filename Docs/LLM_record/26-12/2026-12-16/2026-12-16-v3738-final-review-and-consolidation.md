# V3.7.38 终审：暂存区代码审查、缺陷修复与版本归并

## 日期与时间

- 2026-12-16 12:14–12:35（Asia/Shanghai）
- 任务等级：**L2**（暂存区审查 + 缺陷修复 + 文档/文件树同步 + 版本归并；沿用 2026-12-15 首次 V3.7.38 审查口径，不新增架构/依赖/目录）
- 用户明确指令：按 `Docs/Force_command.md` 对当前**暂存区**（HEAD `fb1e627e4` V3.7.37 之后、共 72 文件的整批暂存改动，含过程 V3.7.38/39/40）做 code review，修复潜在 bug，将多次不规范的提交信息整合为唯一版本 **V3.7.38**，更新相关文档与文件树，并输出本次 commit message。**禁止任何 Git 写操作**（不 add/commit/stash/reset/checkout），所有修复只留在工作区供用户查看 `git diff`。

## 问题分析（核心症状 → 根本原因 → 受影响模块）

1. **版本口径再次分裂**：上一轮审查曾将 Wayback/Georef 归并为 V3.7.38（2026-12-15），但随后又有校园脚本（过程 V3.7.39）与高德全要素提取（过程 V3.7.40）叠加上来并暂存；README 三处为 V3.7.40，CHANGELOG 并存 V3.7.38 / V3.7.39 / V3.7.40 三条，版本表/过程日志/结构树注释相互漂移。
2. **配置门禁失败**：`CheckConfigRegistry.py` 报 F2——`frontend/src/config/publicRuntime.ts` 使用 `VITE_WAYBACK_RESOLVE_URL`，但 `deploy/.env`、`.env.local`、`.env.example` 与 `backend/config/catalog.py` 均未登记（上一轮审查时该键尚未加入或漏检）。
3. **校园建模脚本（`Scripts/campus_fine_3d.py`）几何/贴图缺陷**：
   - `add_temporary_reference_plane` 把图像左上角顶点映射到 UV `(0,0)`，Blender UV 的 `v=0` 在图像底部，导致 `verify_topdown.png` 的参考底图**上下翻转**（注释写 `+Y 应取 v=1`，代码却相反）。
   - `build_water_and_bridges` 用 `flat_poly_px` 在 `z=0.18` 整面填充外扩后的驳岸多边形，完全**盖住** `z=0.05` 的水面（`ring_between_polys_px` 已实现却未被使用），湖面呈现为岸石色而非水色。
   - 屋顶设备间/光伏高度悬空：梳状教学楼主体顶面 `h-1.1`、通用建筑主体顶面 `h-1.1`、回字形主楼主体顶面 `26.9`，但设备间/光伏却按 `h`/`28.0` 放置，**高出屋面 1.1 m**。
   - `pv_boxes_on_poly` 仅按包围盒铺光伏：南侧 4 栋斜向教学楼（8°）等旋转/非矩形屋面会产生**伸出轮廓悬空的光伏板**；通用建筑电梯机房固定在包围盒西北角，斜向轮廓上同样落到屋面外。
4. **Georef 后端边界防护缺口**：
   - `vector_engine` 直接透传 `feature.get("properties")`，非对象（如数组/字符串）会写出**不合规 GeoJSON**；`properties: null` 则被静默改成 `{}` 但缺少显式契约。
   - `model3d_engine` 的 `POSITION` accessor 索引只校验上界，**负索引在 Python 中回绕**到最后一个 accessor；`scene.nodes`/`children` 非整数会被 `int()` 转成 500 而非 400。
5. **前端小缺陷**：`GeorefStudio.acceptFile` 的矢量模式接受任意 `.json`，把坐标 sidecar（`*.georef.json`）误投到主文件区也会通过前端校验并提交为 GeoJSON；`waybackTileStatus` 对 Worker 返回 `status: null` 时 `Number(null)=0` 被当作合法状态；`fetch_wayback_layers.py --json` 顶层缺少 JS 版已有的 `url_template`/`tile_scheme`。
6. **存量测试失败（非暂存引入，不越权修）**：`frontend/tests/cesium/cloudRenderBudget.test.ts` 期望 `smooth.layer0Coverage=0.28`，`cloudQualityPresets.ts` 实际 `0.20`，`git show HEAD` 已存在，与本批无关，按 §2.5 仅记录。

## 候选方案对比 → 选定方案

1. 仅改 README/CHANGELOG 版本号：配置门禁仍失败、脚本/后端缺陷仍存，否决。
2. 重写暂存架构或新增通用模块：超出审查范围且风险高，否决。
3. **选定**：保留暂存区全部架构与功能主体，只做定点缺陷修复；版本按 SSOT 收敛为唯一 `V3.7.38 (2026-12-16)`；过程日志只加版本归并说明不改正文；新增本终审日志；不触碰 Git 索引。

## Mermaid（§2.9：跨模块协同变更）

```mermaid
flowchart LR
    IDX[暂存区索引 72 文件<br/>HEAD V3.7.37] --> REVIEW[只读审查：Wayback / Georef / 校园脚本 / 高德 / 文档]
    REVIEW --> CFG[配置登记：VITE_WAYBACK_RESOLVE_URL<br/>.env / .env.local / .env.example / catalog.py]
    REVIEW --> CAMPUS[校园脚本修复：UV 翻转 / 驳岸环带<br/>屋顶贴合 / 光伏内判定 / 机房居中]
    REVIEW --> BE[Georef 边界防护：properties 类型<br/>GLB 负索引与非整数节点]
    REVIEW --> FE[前端小修：拒绝 *.georef.json 作矢量载荷<br/>status:null 归一 / 摘要清理]
    CFG & CAMPUS & BE & FE --> DOC[README×3 + CHANGELOG 单一 V3.7.38<br/>结构树 / 过程日志版本注记 / 本日志]
    DOC --> GATE[测试与门禁：pytest 401 / vitest 730+1 存量<br/>vue-tsc / ESLint / 六项门禁 / 红线扫描]
    GATE --> WT[未暂存工作区改动<br/>用户自行 git diff 复核并提交 V3.7.38]
```

## 修改内容

### 1. 配置登记（门禁修复）

- `deploy/.env.example`、`deploy/.env`、`deploy/.env.local`：在 `VITE_DISTRICT_FIVE_LEVEL_BASE_URL` 后登记 `VITE_WAYBACK_RESOLVE_URL=https://api.negiao.cn/api/wayback/resolve`（CF Worker negiao-api，L1 公开常量）。
- `backend/config/catalog.py`：新增同名 L1 登记项（default / secret=false / 描述）。
- 结果：`python Scripts/CheckConfigRegistry.py` 全绿（catalog 174 key · 前端 VITE 27 个）。

### 2. 校园建模脚本 `Scripts/campus_fine_3d.py`

- 新增 `point_in_polygon_px()` 射线法点内判定；`pv_boxes_on_poly()` 逐块检查四角点是否都在屋面多边形内，过滤旋转/斜向屋面（南侧 4 栋斜向教学楼、回字形主楼北侧屋面条带等）越界光伏板。
- `add_temporary_reference_plane()`：参考底图 UV 改为 `左上(0,1) / 右上(1,1) / 右下(1,0) / 左下(0,0)`，修正顶视验证图上下翻转。
- `build_water_and_bridges()`：驳岸改用 `ring_between_polys_px()` 生成「外扩轮廓 − 湖岸轮廓」环带，水面不再被整面岸石遮挡。
- 屋顶高度贴合：回字形主楼设备间 `26.88→30.08`、光伏 `26.92`；梳状教学楼光伏 `h-1.08`；通用建筑电梯机房 `h-1.12→h+1.28` 且改为**屋面居中**放置（不再固定包围盒西北角）、光伏 `h-1.08`；光伏盒数为空时不创建空网格。

### 3. Georef 后端边界防护

- `backend/domains/tiles/georef/vector_engine.py`：`Feature.properties` 必须为 JSON 对象或 `null`（`null` 归一为 `{}`，其余抛 `ValueError` → 400）。
- `backend/domains/tiles/georef/model3d_engine.py`：新增 `is_index()`（排除 bool），`POSITION` accessor 拒绝负索引与越界；`mesh`/`scene.nodes`/`children` 非整数索引跳过而非 `int()` 抛 500；非 dict 节点/网格/primitive/accessor 容错跳过。
- `backend/domains/tiles/georef/router.py`、`__init__.py`：模块 docstring 更新为五端点/三引擎事实。
- `backend/scripts/fetch_wayback_layers.py`：`--json` 顶层补 `url_template` / `tile_scheme`，与 JS 版对齐。
- 回归测试：`test_georef_restore_vector.py` 新增非对象 properties 拒绝与 null 归一；`test_georef_restore_model3d.py` 新增 `POSITION=-1` 拒绝。

### 4. 前端小修

- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：矢量模式主文件校验排除 `*.georef.json`（sidecar 只能投到坐标文件区）；选择新文件时清空上次 `restoreSummary`。
- `frontend/src/domains/ol/composables/waybackTileStatus.ts`：`status` 为 `null`/`undefined`/空串时归一为 `null`，不再被 `Number(null)=0` 误判。
- 高德实机反馈修复（本批内）：`amap/decode.ts` gzip 改用 `Blob.stream().pipeThrough(new DecompressionStream('gzip'))` 修复 >64KB 解压背压死锁；`amap/pbf.ts` 不支持 wiretype 抛错 + `msg` 强制推进；`amap/fetch.ts` 起始上报总进度；`amapVectorFetcher.test.ts` 增至 14 用例。

### 5. 版本归并与文档同步

- `README.md`：项目简介、版本演进表首行（恒定 3 行，删除 V3.7.39/V3.7.40 与最旧行）、页脚三处统一 **V3.7.38（2026-12-16）**。
- `Docs/Guide/CHANGELOG.md`：将 V3.7.40 / V3.7.39 / V3.7.38 三条合并为唯一 `### V3.7.38 (2026-12-16)` 正式条目，含版本归并说明、Wayback/Georef/校园脚本/高德四块内容、两轮审查修复与全部过程日志/架构链接。
- `Docs/Guide/frontend-structure.md`：高德相关注释版本标签 V3.7.40 → V3.7.38。
- `Docs/Guide/project-structure.md`：2026-12-16 日志目录说明与新增本终审日志；2026-12-15 校园日志标注「过程编号 V3.7.39，并入 V3.7.38」。
- `Docs/Guide/backend-structure.md`：`vector_engine.py` / `model3d_engine.py` 注释补充 properties 校验与负索引拒绝。
- 过程日志版本注记：`2026-12-15-campus-fine-3d-blender-script.md`、`2026-12-16-amap-full-vector-fetch.md` 标题与顶部加版本归并说明（正文保留不改）。
- `Docs/TODO/bugfix-optimization-plan.md`：`VITE_WAYBACK_RESOLVE_URL` 条目更新为已收口。

## 修改原因

- 版本 SSOT 必须单一：一次提交对应一个正式修订号；过程编号仅留追溯。
- 配置门禁失败会阻断 CI/发布；且该键属于本批暂存功能（Wayback 瓦片查询），理应在本次审查收口。
- 校园脚本是用户要求可直接运行的 Blender 建模脚本，底图翻转会误导人工核验、水面被遮挡与屋顶构件悬空/光伏越界属于直接可见的模型缺陷。
- 后端回注端点面向外部 AI/工具产物，畸形输入不得生成不合规 GeoJSON 或因 Python 负索引/类型异常产生 500 或错误 region。

## 影响范围

- 配置与部署面（仅 L1 非密默认值）：`deploy/.env`、`deploy/.env.local`、`deploy/.env.example`、`backend/config/catalog.py`。
- 后端 Georef：`domains/tiles/georef/{vector_engine,model3d_engine,router,__init__}.py`、`scripts/fetch_wayback_layers.py`、两组单测。
- 脚本：`Scripts/campus_fine_3d.py`。
- 前端：`GeorefStudio.ts`、`waybackTileStatus.ts`（其余暂存前端文件审查通过、无改动）。
- 文档：README、CHANGELOG、frontend/backend/project 结构树、三份过程日志注记、TODO、本终审日志。
- 未触及 Git 索引、依赖版本、数据库、HF 部署配置、`/proxy/*`、`/tiles/*`。

## 解决方案

1. 逐文件审阅暂存区 `git diff --cached`（72 文件），按 Wayback → Georef 后端/前端/Cesium → 校园脚本 → 高德全要素 → 文档五条链路核对数据流与边界条件，并跑全量测试/门禁建立基线（发现 CheckConfigRegistry F2 与 1 项 HEAD 存量失败）。
2. 对每个疑点先用最小脚本/数值推演确认（如 `DecompressionStream` 背压复现、斜向建筑包围盒与多边形关系、水面 z 高度覆盖关系），再做最小修复并补回归。
3. 按 SSOT 合并版本条目与 README 三处；过程日志只加版本注记；新增本终审日志并登记结构树。
4. 全量复跑 pytest、Vitest、vue-tsc、ESLint 与全部静态门禁；`git diff --check` 与 §11.2 红线扫描确认无新增问题。

## 性能指标

未实测性能基准。本次修复均为边界正确性/几何修正：`pv_boxes_on_poly` 新增点内判定为 O(rows×cols×polygonVertices)（每栋建筑 < 100 次计算）；其余为常数级校验，无运行时性能回归；高德 gzip 改用 `pipeThrough` 同时消除大包卡死。

## 测试方案

### Agent 已执行

- `backend/.venv/Scripts/python.exe -m pytest backend/tests -q`：**401 passed**, 13 subtests passed（原 399 + 新增 2 条边界回归）。
- `npx vitest run`（frontend）：**94 文件通过 / 1 文件失败，730 tests 通过 / 1 失败**；唯一失败为 HEAD 存量 `tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言（期望 0.28、实现 0.20，HEAD 已存在，按 §2.5 记录未改）。
- `npx vue-tsc --noEmit`：通过（0 error）。
- ESLint（全部暂存前端源文件 + 本次改动文件）：通过（0 error / 0 warning）。
- `python -m py_compile Scripts/campus_fine_3d.py`：通过。
- 门禁：`CheckStructureTree.py` ✅（908/908）、`CheckConfigRegistry.py` ✅（catalog 174 · VITE 27，全绿）、`CheckVersionConsistency.py` ✅（V3.7.38 三处一致、版本表 3 行）、`CheckDocumentation.py` ✅（后端树 124/124，TODO 44/0）、`CheckDomainDeps.py` ✅（TOTAL 0）、`CheckUiConventions.py` ✅、`CheckVueParadigm.py` ✅（86 组件）、`backend/scripts/check_app_import.py` ✅（137 路由，无 `/proxy/*` 与 `/tiles/*`）。
- 平台红线（§11.2）：`git grep` 模式串仅命中已知假阳性 `maxRayDistance`（体积云参数）；`deploy/.env` 基线三项无命中。
- `git diff --check`：无空白错误。
- 未执行任何 Git 写操作；暂存区索引保持用户原状，全部修复位于工作区未暂存改动。

### 待用户实机验证

1. 重新运行 `blender -b --python Scripts/campus_fine_3d.py`：`verify_topdown.png` 参考底图方向应与原影像一致（不再上下翻转）；湖面显示为水色且岸带为环状；屋顶设备间/光伏贴合屋面板、无悬空；南侧斜向教学楼光伏不再伸出屋面；电梯机房位于屋面中部。
2. 高德 tab 五层抓取（尤其 `all`）：确认抓取完成并分层入库/下载；`poi` 单层与 `transit` 单层可用；取消/空选集行为正常（延续上一轮验证项）。
3. Georef 3D/矢量回注：`*.georef.json` 拖入矢量主文件区应提示类型错误；畸形 GLB（负 accessor/非整数节点）与非法 properties 返回 400 而非 500/输出非法 GeoJSON；正常回注流程不回归。
4. Wayback 网格点击查询：快照/上线日期、官方查询链接与边缘探测降级文案正常（`VITE_WAYBACK_RESOLVE_URL` 本地/生产 env 已登记）。
5. 由用户自行 `git diff` 复核本次工作区修复并 `git add`/`git commit`（commit message 见交接块）。

## 变更文件清单

本次终审在工作区修改（均未 `git add`，叠加在用户暂存区之上）：

- `deploy/.env.example`、`deploy/.env`、`deploy/.env.local` — 登记 `VITE_WAYBACK_RESOLVE_URL`（L1 公开常量）。
- `backend/config/catalog.py` — 登记 `VITE_WAYBACK_RESOLVE_URL` 目录项。
- `backend/domains/tiles/georef/vector_engine.py` — `Feature.properties` 对象/null 校验。
- `backend/domains/tiles/georef/model3d_engine.py` — 负 POSITION 索引与非整数节点索引防护。
- `backend/domains/tiles/georef/router.py`、`__init__.py` — 五端点/三引擎 docstring 对齐。
- `backend/scripts/fetch_wayback_layers.py` — `--json` 顶层 `url_template` / `tile_scheme` 对齐。
- `backend/tests/test_georef_restore_vector.py`、`backend/tests/test_georef_restore_model3d.py` — 新增边界回归。
- `Scripts/campus_fine_3d.py` — UV 翻转 / 驳岸环带 / 屋顶高度贴合 / 光伏点内过滤 / 机房居中。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts` — 排除 `*.georef.json` 作矢量载荷；新文件清空摘要。
- `frontend/src/domains/ol/composables/waybackTileStatus.ts` — `status:null` 归一处理。
- `README.md`、`Docs/Guide/CHANGELOG.md` — 版本三处与单一条目统一 V3.7.38（2026-12-16）。
- `Docs/Guide/frontend-structure.md`、`Docs/Guide/backend-structure.md`、`Docs/Guide/project-structure.md` — 版本标签/行为注释/本日志登记。
- `Docs/LLM_record/26-12/2026-12-15/2026-12-15-campus-fine-3d-blender-script.md`、`Docs/LLM_record/26-12/2026-12-16/2026-12-16-amap-full-vector-fetch.md` — 过程日志版本归并说明（正文保留）。
- `Docs/TODO/bugfix-optimization-plan.md` — `VITE_WAYBACK_RESOLVE_URL` 条目更新为已收口。
- `Docs/LLM_record/26-12/2026-12-16/2026-12-16-v3738-final-review-and-consolidation.md` — 本终审日志。

暂存区原有 72 文件改动（Wayback、Georef 2D/3D、校园脚本、高德全要素、文档与测试）保持原样，详见各过程日志与上一轮审查日志。

## 遗留与风险

- **HEAD 存量测试失败**：`tests/cesium/cloudRenderBudget.test.ts` 的 `layer0Coverage` 断言与 `cloudQualityPresets.ts` 不一致（0.28 vs 0.20），非本批引入，按 §2.5 仅记录；需云画质负责人确认以哪一侧为准。
- **实机未验收**：沙盒未运行 Blender/浏览器/高德真实瓦片；校园脚本几何修正、高德全量抓取、Georef 回注与 Wayback 查询需用户按上述清单实机确认。
- **校园脚本视觉细节**：`add_wall_bands_px` 对 2 点线段会同时生成两侧窗带（内侧隐藏于墙体，浪费少量几何）；未在本轮改动以避免影响已验收外观，如后续追求极致面数可单独优化。
- **3D Tiles 导入**：回注产物锁定 `root.transform`，不参与地形自动配准；需要微调时使用 TOC 高程滑杆。
- **工作区与暂存区叠加**：本终审全部修复为未暂存改动，用户需自行复核并 `git add` 后提交；未执行任何 Git 写操作。
