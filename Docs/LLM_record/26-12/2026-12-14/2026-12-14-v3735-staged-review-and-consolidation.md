# V3.7.35 暂存区代码审查、缺陷修复与版本归并

## 日期与时间

- 2026-12-14 18:40–18:50（Asia/Shanghai）。
- 任务等级：L2（审查、缺陷修复、文档/版本/文件树同步；不新增架构、不改依赖配置）。
- 用户明确指令：按 `Docs/Force_command.md` 审查暂存区；将本批多次不规范提交整合为唯一版本 **V3.7.35**；输出 commit message。首轮要求 Git 零写入以便查看工作区变化；18:52 用户追加明确授权「修复所有的 bug，并将你的 bug 全部加入到暂存区」，按 §0 覆盖首轮禁令，仅暂存本任务修复文件。并行 Agent 的代码与本任务无关，用户同时免除测试。
- **18:57 用户再次明确指令**：恢复机器人 auto-merge workflow；理由是每日大量机器人依赖更新与统计脚本 PR 不触碰业务逻辑，应由 `auto-merge.yaml` 在 check 通过后自动合并到 main。据此按 §0 对 §12.2/§12.7 作**本次任务级豁免**，原样恢复并暂存该 workflow。
- 规范依据：§0（当前用户指令优先于 §5 版本号逐任务递增，并对本任务豁免 §12.2/§12.7）、§2.1（Git 读写边界由用户逐次授权）、§2.3（部署面改动需写明动机）、§4（SSOT）、§6（日志规范）、§7（DoD）、§8（交接块）、§12.7（默认禁止仓库级 auto-merge，本任务经用户明确豁免）。

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

1. 暂存区 117 个文件 / 3848 行新增包含多轮过程版本（V3.7.35–V3.7.39 口径），README 与 CHANGELOG 的 V3.7.35 条目只覆盖大数据导入，V3.7.34 条目却混入了本批 Cesium 渲染改动，版本语义与 HEAD（V3.7.34）边界不清。影响版本 SSOT、构建注入的 `__APP_VERSION__`、交接导航。
2. `czmlLoader` 改为在 Worker 中预解析 JSON 后调用 `Cesium.CzmlDataSource.load(sourcePackets)`，但保留了 `blobUrl` 的创建与所有权而未传 `sourceUri`。Cesium 1.146 的 `CzmlDataSourceLoadOptions.sourceUri` 用于解析包内相对资源引用；丢失它会使含相对 `uri` 的 CZML 资源解析基准改变，属本次改造引入的可复现回归。影响 CZML 导入。
3. 暂存日志 `2026-12-14-cesium-performance-grounding-rendering-implementation.md` 头部 3 行含 Markdown 双空格尾随空白，`git diff --cached --check` 报 3 处错误；同批日志仍写 V3.7.34 与「终审补丁未重测」，与本次统一复核结果不符。影响提交前 whitespace 门禁与文档可信度。
4. 暂存新增 `.github/workflows/auto-merge.yml` 以定时（每 30 分钟）+ `workflow_run` 触发 `gh pr merge --squash`，自动合并 Dependabot 与 `automation/traffic-stats` PR。Force_command §12.7 第 1 条默认禁止仓库级 auto-merge，§12.2 要求逐次显式授权。初轮据此判定为阻断项并一度删除；用户 18:57 明确说明这些 PR 只含依赖更新与统计脚本、不涉业务逻辑，要求在 check 通过后自动合并到 main，故本任务按 §0 豁免，**已原样恢复并保留在索引**。影响仓库治理与权限边界，风险由用户知悉并接受。

### 候选方案与选择

- 只改 README 版本号：无法清除 CHANGELOG 归属错误与 whitespace 门禁失败，舍弃。
- 删除 workflow：初轮依默认规范执行过，用户 18:57 明确要求恢复并给出业务理由，故撤销该处理。
- 改写为仅检查不合并：会改变用户既有自动化预期，且用户明确要求自动合并，舍弃。
- 选定：保留全部暂存架构与代码主体，仅修 CZML 回归、统一文档版本口径、清理 whitespace、补本次审查日志并同步结构树；workflow 按用户明确豁免原样保留（blob `18c7059e0` 逐字恢复）。

```mermaid
flowchart LR
    IDX[暂存区索引 117 文件] --> WT[工作区复核与定点修复]
    WT --> CZML[czmlLoader sourceUri 修复]
    WT --> DOC[README / CHANGELOG / 日志 / TODO 版本归一]
    WT --> GATE[类型 / 测试 / lint / 结构 / 配置门禁]
    DOC --> SSOT[README 唯一版本 V3.7.35]
    SSOT --> TREE[project-structure 结构树登记]
    IDX -.不可写.-> USER[用户自行 add / commit]
    WF[auto-merge.yml] -.用户 18:57 明确豁免后原样恢复并暂存.-> IDX
```

## 修改内容

1. **CZML 相对资源回归修复**（`frontend/src/domains/cesium/composables/dataImport/loaders/czmlLoader.ts`）：`CzmlDataSource.load(sourcePackets, { sourceUri: blobUrl })`，在避免二次下载/解析的同时保留既有相对链接解析基准；`blobUrl` 仍由 `ownImportBlob` 统一管理。
2. **版本归并为 V3.7.35**：README「项目简介」「版本演进」「页脚」三处保持 V3.7.35（前两处暂存已有，本次补齐演进表概要并将 Cesium 工作并入概要）；CHANGELOG 新增归并说明与 Cesium 段，撤销 V3.7.34 条目中被暂存混入的 Cesium 条目与链接，使 HEAD 版本记录与已提交内容一致。
3. **日志与 TODO 口径同步**：Cesium 实施日志版本改 V3.7.35 并清除 3 处尾随空白；导入日志测试表更新为本次复核数据；`bugfix-optimization-plan.md` 新增条目的过程编号改为 V3.7.35；`frontend-structure.md` 的「未执行」说明改为实际复核结果。
4. **新增审查日志与结构树登记**：本文按 §6 全章节落盘，并在 `Docs/Guide/project-structure.md` 的 `26-12/2026-12-14/` 分支登记。
5. **恢复并保留 auto-merge workflow**（用户 18:57 明确指令）：初轮按默认规范删除后，依据用户「机器人 PR 只含依赖与统计脚本、不涉业务逻辑，check 通过即自动合并到 main」的说明，从 Git blob `18c7059e0` 逐字恢复 `.github/workflows/auto-merge.yml` 并重新暂存，内容与原暂存版本完全一致。该处理是 §0 对 §12.2/§12.7 的**本任务级豁免**，不跨会话、不跨仓库继承；动机与风险在此记录（§2.3）。
6. **撤销 FPS 面板的 DEV-only 误改**（用户 19:04 指出）：暂存补丁曾把 `viewer.scene.debugShowFramesPerSecond` 从常开 `true` 改为 `import.meta.env.DEV`，导致线上无法实时观察帧率/帧耗时。已恢复 `true` 并补语义注释（按需渲染开启后空闲低 FPS 属省电而非卡顿）；CHANGELOG、架构文档、Cesium 方案与实施日志中的「仅 DEV 显示」表述同步更正。该行为与 CHANGELOG V3.4.x P3 定夺「`debugShowFramesPerSecond` 保留常开」一致。

## 修改原因

暂存代码主体（导入 pipeline、贴地策略、渲染治理、资源预算）经复核设计合理且测试覆盖充分；本次改动只处理会造成解析基准漂移、版本误读和门禁失败的具体缺陷，避免扩大审查范围。workflow 的去留完全按用户在当前会话的明确指令执行：18:52 授权暂存修复，18:57 要求恢复机器人自动合并并说明理由，故最终保留原样。

## 影响范围

前端 CZML 导入加载器；README、CHANGELOG、frontend-structure、project-structure、两份实施日志、TODO 滚动规划；`.github/workflows/auto-merge.yml` 原样恢复并保留在索引（部署面文件，豁免动机见「修改内容」第 5 条）。不涉及后端、配置 key、部署参数值或依赖版本。

## 解决方案

对 CZML 采用 Cesium 官方公开的 `sourceUri` 选项恢复原解析基准，不改 Worker 解析与资源所有权链路。版本信息按 SSOT 收敛：README 为唯一权威，CHANGELOG 只保留归并后的单一正式条目，过程日志保留原名作追溯。工作流按用户 18:57 明确豁免保留原样，未改写触发条件、权限或合并策略。

## 性能指标

本任务为审查/修复，不引入性能相关改动。既有性能边界仍以 V3.7.35 导入与 Cesium 实施日志为准：窗口预算不等于严格堆内存上限，SDK 同步解析与 GPU 上传不可完全抢占。

## 测试方案

| Agent 已执行 | 结果 |
|---|---|
| `git status --short` / `git diff --cached --name-status` / `--stat` | 只读；提交前索引 118 文件、3951 插入、1025 删除；当时 HEAD 为 V3.7.34。该批随后由用户提交为 `5c36a6b6b V3.7.35` |
| `npx vue-tsc --noEmit` | 通过（0 错误，含本次 CZML 选项改动前基线；改动后复验见下） |
| `npx vitest run` | 通过：80 文件 / 622 测试 |
| `npx eslint src/` | 通过：0 error / 0 warning |
| `python Scripts/CheckStructureTree.py` | 通过：文档条目与磁盘文件一致，漏登记 0 |
| `python Scripts/CheckConfigRegistry.py` | 通过：B1–B4 / F1–F3 全绿 |
| `npm run build` | 被沙盒批量删除保护拦截 `dist/assets`（301 项 > 阈值 50），**未完成构建，非代码编译错误** |
| `git diff --cached --check` | 初轮暂存日志 3 处尾随空白；修复后按授权重新暂存，最终退出码 0 |
| 平台红线自查（§11.2，用 Grep 工具代替本沙盒不可用的 `rg`） | 仅命中云模块既有 `maxRayDistance`（`xray` 子串误报，逐条核对）；`deploy/.env` 危险基线 0 匹配；本次新增改动不含禁项 |

待用户实机验证：CZML 含相对 `uri` 的模型/图片资源在修复后可解析；2D/3D 导入 HUD 与样例菜单的最终视觉和触屏目标；真实地形/GPU、设备 p95 与大数据矩阵。以上均未在本次审查中执行。

## 变更文件清单

- `frontend/src/domains/cesium/composables/dataImport/loaders/czmlLoader.ts`：恢复 CZML 相对资源解析基准。
- `README.md`：版本演进概要并入 Cesium 工作，三处版本口径 V3.7.35。
- `Docs/Guide/CHANGELOG.md`：V3.7.35 单一正式条目 + 归并说明；V3.7.34 恢复为已提交内容。
- `Docs/Guide/frontend-structure.md`：回归测试状态改为本次实测。
- `Docs/Guide/project-structure.md`：登记本审查日志。
- `Docs/TODO/bugfix-optimization-plan.md`：过程编号改为 V3.7.35。
- `Docs/LLM_record/26-12/2026-12-14/2026-12-14-cesium-performance-grounding-rendering-implementation.md`：版本、whitespace、复核结果同步。
- `Docs/LLM_record/26-12/2026-12-14/2026-12-14-large-data-import-pipeline.md`：测试表更新为复核数据。
- 本文：审查、修复、门禁、机器人 workflow 例外与交接记录。

## 遗留与风险

1. **治理例外（已知风险）**：`.github/workflows/auto-merge.yml` 按用户 18:57 明确指令原样恢复并保留，机器人 PR 在 required checks 通过后自动合并到 main。风险是若 `PR Check` 未覆盖依赖/统计脚本的全部破坏性变更，错误合并可能进入 main；用户已说明这类 PR 不涉业务逻辑并接受该自动化。此豁免仅对本次任务有效，不改变 Force_command 默认规则。
2. **暂存范围**：仅本任务修复文件按用户 18:52 授权加入索引，workflow 按 18:57 指令恢复；并行 Agent 的改动与其它既有暂存内容未被触碰。用户提交前仍应复核 `git diff --cached`。
3. 构建未在沙盒完成；浏览器/GPU/真实地形与触屏验收未执行，不声称已完成。
4. `frontend/package.json` 中依赖 minor/patch 升级随暂存区保留；本次未重新生成锁文件，锁文件为原暂存内容。

## 测试方案补充（修复后复验）

修复 CZML `sourceUri` 后再次执行 `npx vue-tsc --noEmit`（退出码 0）与 `npx vitest run`（80 文件 / 622 测试全部通过）；全部门禁在修复后复跑仍为全绿，工作区 `git diff --check` 无新增尾随空白。18:52 用户追加授权并免除后续测试后，仅做 Git 只读核验；18:57 按用户明确指令从 blob `18c7059e0` 逐字恢复 `.github/workflows/auto-merge.yml` 并重新暂存。上述「118 文件（+3951/−1025）」是**提交前**索引快照；该批已由用户侧于 18:59 以 `5c36a6b6b V3.7.35` 提交，其中 FPS 面板仍为 `import.meta.env.DEV`。

19:04 用户指出这是误修复并要求线上也显示实时帧率/帧耗时。已把 `viewer.scene.debugShowFramesPerSecond` 恢复为常开 `true`，同步更正 CHANGELOG、架构文档、Cesium 方案与实施日志中的「仅 DEV」表述，并按既有暂存授权加入索引。当前 HEAD 为 `5c36a6b6b`，待提交的增量仅 6 个文件（+9/−7）；并行 Agent 的未跟踪/未暂存文件未触碰。**未再运行测试。**
