# V3.7.36 暂存区代码审查、缺陷修复与版本归并

## 日期与时间

- 2026-12-15 11:10–11:35（Asia/Shanghai）。
- 任务等级：L2（审查、缺陷修复、文档/版本/文件树同步；不新增架构、不改依赖与配置 key）。
- 用户明确指令：按 `Docs/Force_command.md` 审查暂存区代码；将本批多次不规范的提交信息整合为唯一版本 **V3.7.36**；修复潜在缺陷；更新相关文档与文件树；输出 commit message。**禁止任何 Git 写操作**（不 add/commit/stash/reset/checkout），所有修复仅留在工作区供用户查看 `git diff` 与提交前复核。
- 交付核对说明：本 Agent 全程未执行任何 Git 写命令；但 11:25:49 检查发现 `.git/index` 被外部更新（可能为并行会话/IDE 暂存），已跟踪文件的修复与文档改动此时已进入暂存区（`git diff` 为空、`git diff --cached` 含全部改动）；本审查日志仍为未跟踪文件。该状态非本 Agent 暂存所致，特此记录。
- 规范依据：§0（用户当前指令优先于 §5 的逐任务递增，并明确禁止 Git 写操作）、§2.1（版本控制决策权归用户）、§2.5（审查顺带发现只记录不越权扩大）、§4（SSOT）、§6（日志规范）、§7（DoD）、§8（交接块）。

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

1. **版本口径分散**：暂存区 78 个文件（+4530/−1236）包含 V3.7.36 / V3.7.37 / V3.7.38 / V3.7.39 四轮过程编号；README 三处写 V3.7.39、CHANGELOG 有四条独立条目、架构文档写「V3.7.39」，而 HEAD 为 V3.7.35。影响版本 SSOT、Vite 构建注入的 `__APP_VERSION__` 与交接导航。
2. **文件树/文档滞后**：`Docs/Guide/project-structure.md` 未登记 3 份 2026-12-14 新日志与 2026-12-15 日志目录；`frontend-structure.md` 对 `tilesetTerrainFit.ts`、`CloudShadowPass.ts`、`AerialPerspectiveEffect.ts`、`AtmospherePostProcess.ts` 等描述仍是改造前口径，且未记录本批 8 个新增测试；架构文档仍写中间轮次的 `shadowFar` 22/24/26 km 与 PCF 6/8/12（最终预设已随三档观感回归 V3.7.35 改回 25/30/45 km 与 4/4/8）。
3. **暂存代码潜在缺陷（逐项复核结论）**：
   - `setupCloudIntegration.ts`：加载期间任意参数变化都会再次触发 deep watch，并发等待同一 `initPromise` 的调用各自弹出「体积云已就绪」与提示，重复弹窗。
   - `imageryProviderBuilders.ts`：WMS 元数据解析使用单一 `wmsResolvingPromise` 与共享 `wmsResolvingCanceled`；快速切换 URL 时旧请求落地会误关新遮罩、清除新取消标记并可能把旧结果应用到新地址。
   - `customIonLayer.ts`：取消只置 `ionLoadCanceled`，`ensureCustomIonLayer` 的三段加载器循环仍会继续尝试地形/影像请求；并发重载时旧轮次还会关闭新轮次遮罩。
   - `useSpatialAnalysis.ts`：共享 `spatialCanceled` 与同 owner 遮罩，并发/快速重开时旧请求的 `finally` 会隐藏新请求遮罩。
   - `assetFetch.ts`：多分片拼接按 `Content-Length` 分配，声明值小于实际字节时会截断/抛 `RangeError`；取消读流时未显式 `reader.cancel()`。
   - `ThreeGeospatialPipeline.ts`：`_applyInitialCloudParams` 漏掉 `secondaryRayDistance` / `skyLightScale` / `groundShadowFloor`（仅 `applyCloudPanelParams` 有映射），独立构造管线时初始值不生效；主云 `u_maxSteps` 未按 shader 512 上限钳制（旧存档 >512 会让步数地板误判剩余距离）；`maxStepsToSun` 默认 8 → `iterCount` 最大 9，而 shader 太阳积分循环上限为 8，会截断固定积分长度、破坏「采样数不改变光学厚度」不变量。
   - `tilesetTerrainFit.ts`：逐顶点贴合成功后 `fitResidual.reason` 仍保留 `'terrain-relief'`，与 `applied:true` 语义冲突，可能误导后续诊断。
   - `wms/arcgisRest.ts`：候选路径探测在外部取消后仍遍历剩余候选（虽会立即失败，但无谓请求）。

### 候选方案与选择

- 仅改 README 版本号：无法清除 CHANGELOG 归属分裂、文档漂移与上述并发/初始化缺陷，舍弃。
- 重写暂存架构：超出审查范围且风险高，舍弃。
- 选定：保留全部暂存架构与代码主体，仅修审查证实的缺陷；版本口径按 SSOT 收敛为 V3.7.36 单一正式条目；同步架构/结构树/TODO 现行态描述并新增本审查日志；不触碰 Git 索引。

```mermaid
flowchart LR
    IDX[暂存区索引 78 文件] --> REVIEW[只读审查 + 定点修复（工作区）]
    REVIEW --> FIX[并发/取消/初始化/分片/贴合诊断修复]
    REVIEW --> DOC[README / CHANGELOG / 架构 / 结构树 / TODO]
    DOC --> SSOT[README 唯一版本 V3.7.36]
    SSOT --> GATE[类型 / 测试 / lint / shaders / 结构 / 配置 / 版本 / 红线]
    FIX --> WT[未暂存工作区改动 + 未跟踪审查日志]
    WT -.用户自行复核与 add.-> USER[用户提交 V3.7.36]
```

## 修改内容

### 1. 代码审查修复（仅工作区）

1. `frontend/src/domains/cesium/modules/cloud/setupCloudIntegration.ts`：新增 `loadNoticeGeneration` 按 generation 去重「就绪」成功提示，失败时允许同 generation 重试重新提示；并发 watcher 不再重复 `msg.success/msg.info`。
2. `frontend/src/domains/cesium/composables/layers/imageryProviderBuilders.ts`：WMS 元数据解析改为「轮次 token + 每轮 AbortController」——切换 URL 中止上一轮、旧轮次不关闭新遮罩/不应用结果；取消时立即清空在途记录，允许同 URL 重新发起。
3. `frontend/src/domains/cesium/composables/layers/customIonLayer.ts`：`ensureCustomIonLayer(shouldAbort?)` 在三段加载器之间检查取消/被取代，取消或新一轮提交后不再发起后续地形/影像请求；加载遮罩按请求序号隔离关闭与取消提示。
4. `frontend/src/domains/ol/spatial-analysis/composables/useSpatialAnalysis.ts`：空间分析请求增加序号与当前控制器，并发时中止上一轮且只有最新一轮可关闭遮罩；被新请求取代的取消不再弹「已取消」。
5. `frontend/src/domains/cesium/modules/cloud/lib/assetFetch.ts`：`concatChunks` 按实际分片字节总长拼接（不信任 Content-Length）；读流异常/取消时 `reader.cancel()` 释放连接。
6. `frontend/src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline.ts` + `cloudFragmentShader.ts`：默认参数补 `secondaryRayDistance: 200.0`；`_applyInitialCloudParams` 补 `skyLightScale` / `secondaryRayDistance` / `groundShadowFloor`；`u_maxSteps` 钳制到 512、`u_maxStepsToSun` 钳制到 11；太阳方向积分循环上限 8→12，覆盖默认 `maxStepsToSun=8` 的 9 阶迭代。
7. `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit.ts`：逐顶点贴合成功（首次 fit 与 refit）后把 `fitResidual.reason` 清为 `null`，与 `applied:true`/`conform` 语义一致。
8. `frontend/src/domains/common/basemap/wms/arcgisRest.ts`：候选端点探测在外部 `AbortSignal` 取消后立即停止。

### 2. 版本归并为 V3.7.36

- `README.md`：项目简介、版本演进表首行（保留 V3.7.35 / V3.7.34 共 3 行）、页脚三处统一 V3.7.36（2026-12-15）。
- `Docs/Guide/CHANGELOG.md`：删除 V3.7.37–V3.7.39 独立条目，将 V3.7.36–V3.7.39 过程内容合并为单一 `V3.7.36 (2026-12-15)` 正式条目，附「版本归并说明」（HEAD 为 V3.7.35，过程日志保留原名作追溯），并按最终生效状态描述逐顶点贴合、云预算/云影、深度驱动射线与观感回归、原生天空恢复、全局遮罩与审查修复。

### 3. 文档与文件树同步

- `Docs/Architecture/cesium-rendering-and-ground-placement.md`：修正云影参数为最终生效值（`shadowFar` 25/30/45 km、`shadowMapSize` 512/512/1024、`shadowPcfTaps` 4/4/8），版本标注 V3.7.39→V3.7.36。
- `Docs/Guide/frontend-structure.md`：更新 `tilesetTerrainFit.ts`、`cloudQualityPresets.ts`、`CloudShadowPass.ts`、`ShadowResolvePass.ts`、`AerialPerspectiveEffect.ts`、`AtmospherePostProcess.ts`、`GlobalLoading.*`、`loading.ts` 注释；补充 V3.7.36 新增 8 个 Cesium 测试的回归说明。
- `Docs/Guide/project-structure.md`：登记 3 份 2026-12-14 新日志、2026-12-15 日志目录及本审查日志。
- `Docs/TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md`：更新 P1 Tileset 残差保护/逐顶点贴合现状与 P2 高 DPR 云阶段链/像素预算现状。
- 新增本日志（按 §6 全章节）。

## 修改原因

暂存代码主体（逐顶点贴地、云像素预算、深度驱动射线、原生天空恢复、全局遮罩进度/取消）经复核设计合理、测试覆盖充分；本次只修复会造成重复提示、旧请求污染新任务、初始化参数遗漏、光学厚度截断与诊断语义冲突的具体缺陷，避免扩大审查范围。版本与文档按 SSOT 收敛到单一 V3.7.36，保证构建版本、历史记录、现行架构与文件树一致。

## 影响范围

- 前端：Cesium 云管线初始化/参数/着色器、3D Tiles 地形贴合诊断、WMS 元数据解析、Ion 资产加载、OL 空间分析请求、全局 loading 遮罩、文档与结构树。
- 不涉及后端、配置 key、部署参数值、依赖版本与 `.github/workflows/`。
- 既有暂存区 78 个文件内容保持原样（仅上述 9 个源文件在工作区追加修复，文档在工作区更新）；未执行任何 Git 写操作。

## 解决方案

- 版本：README 为唯一权威，CHANGELOG 只保留归并后的单一正式条目，过程日志保留原名作追溯链。
- 并发/取消：统一采用「轮次 token + 每轮 AbortController + 当前轮次才可关遮罩/应用结果」模式，覆盖 WMS、Ion 与空间分析；云加载就绪提示按 generation 去重。
- 着色器上限：主云步数与太阳采样在 uniform 入口钳制，并与 shader 循环上限一致，保持「总长度恒定、采样数只改密度」不变量。
- 贴合诊断：成功路径清除失败原因，保留 `conform` 诊断对象供 UI 展示网格与位移区间。

## 性能指标

本任务为审查/修复与文档归并，不引入性能回退或新的性能承诺。既有性能边界不变：像素预算与自适应分辨率、BSM 偏移阈值刷新、逐顶点贴合网格 33×33（约 4KB 位移纹理）与 256 点采样预算。

## 测试方案

| Agent 已执行 | 结果 |
|---|---|
| `git status --short` / `git diff --cached --stat`（只读） | 暂存区 78 文件、+4530/−1236；HEAD 为 `5c36a6b6b V3.7.35`；未执行任何 Git 写操作 |
| `npx vue-tsc --noEmit`（frontend） | 通过，退出码 0 |
| `npx vitest run`（frontend） | 通过：88 文件 / 680 测试 |
| `npx eslint src/`（frontend） | 通过，0 error / 0 warning |
| `node frontend/scripts/bundle-shaders.mjs --check` | 通过：5 个 shader 的 bundle 与 public 镜像一致 |
| `python Scripts/CheckStructureTree.py` | 通过：文档条目 896 · 磁盘文件 896 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | 通过：catalog 172 key · 前端 VITE_ 25 个 |
| `python Scripts/CheckDocumentation.py` | 通过：后端结构树 119/119、TODO 顶层方案 44 索引 0 漏 |
| `python Scripts/CheckVersionConsistency.py` | 通过：V3.7.36 · README 三处 + CHANGELOG 一致，版本表 3 行 |
| `python Scripts/CheckDomainDeps.py` / `CheckUiConventions.py` / `CheckVueParadigm.py` | 全部通过（跨域依赖 0；UI 指标与基线一致；范式化组件 85 个通过） |
| `git diff --check` / `git diff --cached --check` | 均退出码 0（无尾随空白） |
| 平台红线自查（§11.2，grep 替代本沙盒不可用的 `rg`，排除 `.venv`） | 仅命中云模块既有 `maxRayDistance`（`xray` 子串误报，逐条核对）；`deploy/.env` 危险基线 0 匹配；本次改动不含禁项 |

待用户实机验证：体积云三档观感/原生天空黄昏与晨晓/云影跟随云场漂移、逐顶点贴合在真实 3D Tiles 与地形上的视觉/接缝/拾取、高 DPR 像素预算帧率、云资源加载进度与取消、WMS/Ion/空间分析取消与并发切换、云面板分组与折叠状态、移动端触屏目标。以上均未在本次审查中执行。

## 变更文件清单

本次改动文件（交付核对时均已处于暂存区，非本 Agent 暂存）：

- `frontend/src/domains/cesium/modules/cloud/setupCloudIntegration.ts`：就绪提示按 generation 去重。
- `frontend/src/domains/cesium/composables/layers/imageryProviderBuilders.ts`：WMS 元数据解析轮次隔离与取消中止。
- `frontend/src/domains/cesium/composables/layers/customIonLayer.ts`：Ion 加载器链取消/取代中止与遮罩隔离。
- `frontend/src/domains/ol/spatial-analysis/composables/useSpatialAnalysis.ts`：空间分析并发取消与遮罩隔离。
- `frontend/src/domains/cesium/modules/cloud/lib/assetFetch.ts`：分片按实际长度拼接、读流取消释放。
- `frontend/src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline.ts`：初始参数补键、步数/太阳采样上限钳制。
- `frontend/src/domains/cesium/modules/cloud/lib/cloudFragmentShader.ts`：太阳方向积分循环上限 8→12。
- `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit.ts`：贴合成功清除失败原因。
- `frontend/src/domains/common/basemap/wms/arcgisRest.ts`：取消后停止候选端点探测。
- `README.md`：三处版本统一 V3.7.36。
- `Docs/Guide/CHANGELOG.md`：合并 V3.7.36–V3.7.39 为单一 V3.7.36 条目。
- `Docs/Architecture/cesium-rendering-and-ground-placement.md`：现行云影参数与版本标注修正。
- `Docs/Guide/frontend-structure.md`：结构树注释与新增测试说明同步。
- `Docs/Guide/project-structure.md`：登记新日志与今日日志目录。
- `Docs/TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md`：贴地保护与云阶段/预算现状更新。
- 新增（未跟踪，未加入暂存区）：`Docs/LLM_record/26-12/2026-12-15/2026-12-15-v3736-staged-review-and-consolidation.md`（本日志）。

## 遗留与风险

1. 按用户要求本 Agent 未执行任何 Git 写操作；但交付核对发现 `.git/index` 在 11:25:49 被外部更新，已跟踪文件的修复与文档更新已进入暂存区（`git diff --cached` 79 文件、+4593/−1253），新审查日志仍为未跟踪文件，提交前需由用户自行 `git add` 并复核暂存区。若需恢复为未暂存 diff，也需由用户自行操作。
2. 过程日志（`2026-12-14-cloud-quality-shadow-and-terrain-safety.md`、`2026-12-14-tileset-terrain-conform-and-cloud-budget.md` 等）保留中间轮次的参数描述（如 `skyLightScale=2.5`、`secondaryRayDistance=360`、`shadowFar` 22/24/26 km），已被 `2026-12-15-cloud-preset-v3735-and-native-sky.md` 的 V3.7.35 观感回归取代；正式生效参数以 CHANGELOG V3.7.36、架构文档与 `cloudQualityPresets.ts` 为准。
3. 构建未在本沙盒执行（已知 `vite build` 会触发 safe-delete 批量删除保护）；真实 GPU/WebGL2 编译、真实地形/3D Tiles 与设备帧率未实测，仍待用户实机验证。
4. 审查中未顺手修改的观察项：`tilesetTerrainFit.refitTilesetToTerrain` 在「旧地形已有逐顶点位移、新地形同样 relief 但网格采样失败」时会保留旧位移；按 §2.5 记录待后续结合实机判断是否需要清理策略。

## 追加修复（11:30）— 近地平线无体积云回归

用户截图反馈：倾斜视角下，接近地平线（天空/地面分界线）的远处没有任何体积云，形成一圈不自然的空带；预期远处应有低质量/模糊的体积云。

根因：V3.7.38 纯深度驱动改动把 `tMax` 从「云层区间远界」改为 `min(sceneDepth, u_maxRayDistance)`，且 `u_maxRayDistance`（流畅 52 km / 均衡 62 km / 极致 82 km）被当作**相机到云层的绝对距离上限**；同时 V3.7.39 把 `distFade` 改为按相机到云体前沿的绝对距离（48–52 km）淡出。相机高于云层时，近地平线云层入口距离可达 100~250 km，因此被整体裁掉。

修复（`cloudFragmentShader.ts`）：
1. 射线远界改为场景深度（天空取 `1.0e7` 远界），不再用 `u_maxRayDistance` 从相机截断；`nextCloudBoundary` 无交集时返回哨兵 `1.0e9` 直接结束射线。
2. `u_maxRayDistance` 语义改为「进入云层后的 raymarch 采样预算」：空跳到云层入口后设置 `maxDist = min(sceneLimit, entry + u_maxRayDistance)`，步数地板 `stepFloor` 与近区窗口 `nearZone` 均按云层入口后的局部距离计算，保证预算内必能走到末端且近云层入口采样仍细。
3. `marchClouds` 新增 `out float cloudEntry`；远处淡出改按「云内散射前沿 − 云层入口」的云内深度计算，与 `distFadeStart/End`、`maxRayDistance` 同量级，不再裁掉地平线附近的云；同时保留预算末端淡出避免硬边。
4. 远处质量降级：天气/细节 mip 随相机距离增长系数由 `1e-5` 提升到 `3e-5`，进入远处云层时步长按 `max(minStepSize, rayDist * 0.002)` 放粗，近地平线云层自动变模糊但连续，同时避免地平线像素消耗与近景相同的步数。
5. 同步更新 `ThreeGeospatialPipeline.ts` 默认注释、中英文 `maxRayDistance` / `distFade` 面板提示（明确从云层入口/云内深度起算）、架构文档「近地平线云层可见性」段、CHANGELOG V3.7.36 条目与 `cloudPipeline.test.ts` 回归断言。

追加验证：`vue-tsc --noEmit`、`eslint src/`、`vitest run`（88 文件 / 681 测试，含新增云层入口预算回归）与各结构/配置/版本门禁均通过；GLSL 实际 GPU 编译与实机观感仍待用户验证。

## 追加修复（11:38）— 均衡档体积云过黑

用户截图反馈：均衡档体积云效果远不如流畅/极致，云体大面积发黑、颗粒噪点明显。根因：固定太阳方向积分长度后，均衡档保留 `sunIntensity=18 / cloudExposure=2.8 / multiScatteringOctaves=2 / secondaryRayDistance=340`；厚云背光面太阳直射项 `exp(-od)` 被 340 m 积分长度压到接近 0，而 2 阶多次散射提供的能量远低于极致档 6 阶，导致自阴影几乎全黑。V3.7.35 旧公式因采样数同时影响积分总长度，未暴露该问题。

修复（`cloudQualityPresets.ts`）：均衡档光照/曝光/散射阶数对齐极致档——`sunIntensity 18→20`、`cloudExposure 2.8→3.0`、`skyToSunRatio 0.26→0.28`、`multiScatteringOctaves 2→6`；保留 `secondaryRayDistance=340`（短于极致 440，自阴影略亮）、`maxSteps=220 / maxStepsToSun=5 / minStepSize=60 / cloudResolutionScale=0.85 / shadowMapSize=512 / shadowPcfTaps=4` 作为性能档位差异。同步更新预设注释、`cloudRenderBudget.test.ts` 三档取值断言、架构文档、CHANGELOG V3.7.36 条目。

追加验证（均衡档）：`vue-tsc --noEmit` 通过；`eslint` 0 告警；`vitest run` **88 文件 / 681 测试通过**；版本/结构树/配置门禁通过。实机均衡档观感待用户验证。
