# V3.7.32 发布终审：暂存区全量复核、残留缺陷修复与版本统一收口

- **日期与时间**：2026-12-13 16:25（Asia/Shanghai）
- **任务等级**：L2（审查 + 局部 Bug 修复 + 发布文档整合；不新增架构调整）
- **本次版本**：V3.7.31（HEAD）→ **V3.7.32**（本批唯一正式版本）。
- **授权与范围**：用户明确指令「暂存区的代码是多次不规范的 commit 信息，需要整合为一个统一的版本 V3.7.32」。依 Force_command §0 优先级 1（用户当前会话明确指令），以用户指定 V3.7.32 覆盖 §5「逐任务 +1 修订号、不合并」规则，将暂存区全部 205 个文件（原内部 V3.7.32–V3.7.40 共 9 次并行迭代）归并为单一正式版本。本会话**仅执行 Git 只读命令**（status / diff --cached / show），不暂存、不提交、不切分支；本轮修复与文档改动先落工作区供用户审查（收尾时发现外部进程已将其大部分纳入 index，本会话未执行任何 Git 写操作，详见「收尾复核」）。
- **与既有审查的关系**：[前次暂存审查日志](2026-12-13-v3732-staged-review-and-consolidation.md) 已修复第一批行为回归（导出丢点/内洞、TOC 页签状态、PNG 截断、底图绑定等），但其范围当时排除了并行会话的范围选择器批次（内部 V3.7.33–V3.7.40）。本轮按用户最新指令对**完整暂存 diff（205 文件，+11707/−5175）**独立复核，确认前批修复均在位且有回归锁定，并补齐对范围选择器批次的审查与发布整合。

## 一、问题分析（实施前）

1. **版本记录碎片化（发布阻断项）**：README 三处与 CHANGELOG 停在内部 V3.7.40，版本演进表为 40/39/38 三条内部迭代；若按现状提交，版本历史会把「一天内的并行返工」误呈现为 9 个正式版本。根因是多会话并行各自递增。采用单一 V3.7.32 正式条目汇总，README 版本表恢复为 32/31/30 三个正式版本，过程日志保留内部编号并补归并说明。
2. **诊断快照残留（本轮新确认缺陷，P3）**：`extentFromLayers.ts` 的 `buildExtentSourcesFromMap()` 在「无地图 / 无图层」时提前 `return []`，未重置模块级 `lastExtentDiagnostics`。触发链：先枚举到受管图层（如 managed=1、noExtent=1）→ 删除全部图层或地图未就绪 → 再次展开「从图层取范围」→ 选择器空态诊断行（`ExtentPicker.vue` / `CesiumExtentPicker.vue` 的 `tocDiag`）显示「图层=0 受管=1 无范围=1」的矛盾数字。首个错误消费者是空态诊断文案；最强反证是 `tocDiag.managed` 有 `|| allLayers.filter(...)` 兜底——但兜底仅在旧值为 0 时生效，旧值非 0 时恰好穿透。属本批新增文件引入、当前可触发。
3. **格式缺陷（顺带，P3 级外观）**：`extentFromFile.ts` 中 `readText` 的文档注释与 `async function` 粘连在同一行（缺换行），不影响运行但违反注释义务的可读性要求。
4. **其余候选核验后关闭**：底图双广播（watch + setBasemap 各发一次）由面板同值短路吸收；OL 侧 `onSetBasemap` 不返回 false 但 finally 回对齐兜住失败；`useFileUpload` 仅消费 `props.uploadProgress`（子组件已声明并由父级透传）；`getActiveMapEngineAdapter()` 读 shallowReactive Map + ref，watch 可触发重订；`tocWired`/`tocSourceItems` 均为自有 computed（回归锁定）；菜单「边框加入图层树」仅在 OL 影像/瓦片能力位出现；`dispatchLayerActionAsync` 内部捕获异常不会逃逸；i18n 键双语齐全（脚本核验 + 预设契约测试）。测试输出中 `<App>` 的 "Property undefined" Vue warn 来自测试环境挂载，与本批 App.vue 仅删两条 CSS @import 的改动无因果，不作为 finding。

## 二、解决方案与理由

| 方案 | 取舍 |
|---|---|
| 仅改版本号文案 | 不解决诊断残留缺陷，弃用。 |
| 回退范围选择器批次、只发布前批 | 与用户「整合全部暂存改动」指令冲突，弃用。 |
| 全量复核 + 最小修复 + 单一正式版本收口 | 复用既有分层与回归，改动面最小，采用。 |

实施顺序：只读导出完整 diff → 逐文件审查（代码 14579 行 / 文档 7298 行）→ 基线门禁/类型/测试 → 最小修复与回归 → 版本与文档归并 → 复跑门禁/类型/测试/构建/红线扫描。

```mermaid
flowchart LR
    subgraph Before[审查前：暂存区]
        A[内部 V3.7.32–V3.7.40<br/>9 次并行迭代] --> B[README/CHANGELOG 停在 V3.7.40]
        C[buildExtentSourcesFromMap] --> D[提前返回不清零诊断]
        D --> E[空态诊断行显示陈旧计数]
    end
    subgraph After[本轮收口]
        A2[205 文件全量复核] --> B2[单一正式 V3.7.32<br/>README 三处 + CHANGELOG 合并条目]
        C2[枚举入口先清零诊断快照] --> E2[空态诊断与当前状态一致<br/>+1 例回归锁定]
        B2 --> F[过程日志保留内部编号<br/>5 篇补归并说明]
    end
```

## 三、修改内容

1. **修复诊断快照残留**：`buildExtentSourcesFromMap()` 入口处先将 `lastExtentDiagnostics` 清零，再走「无地图 / 无图层」提前返回；正常枚举路径仍在末尾写入真实计数。
2. **补回归**：`tests/extent/extentTocSources.test.ts` 新增「诊断快照」describe（1 例：先枚举出 managed=1/noExtent=1，再分别以 null 地图与空图层地图调用，断言诊断四字段全部归零）。
3. **格式修正**：`extentFromFile.ts` 的 `readText` 注释与函数声明拆为两行。
4. **版本统一（README 三处）**：「项目简介」行 V3.7.40→V3.7.32；「版本演进」表改为 V3.7.32（合并摘要）/V3.7.31/V3.7.30 三行；页脚 V3.7.32。
5. **CHANGELOG 归并**：内部 V3.7.32–V3.7.40 共 9 条合并为单一 V3.7.32 条目（10 项内容，含本轮终审修复），链接全部过程日志与评审稿；V3.7.31 及更早历史不动。
6. **过程日志归并说明**：为 5 篇此前未加说明的日志（范围来源统一、边框落层命令分派、边框落层事件转发、tocWired 模板可见性、统一符号化调研）补「版本归并」引注；在前次整合日志顶部补「后续归并更新」，声明其 commit message 使用限制已被用户最新指令覆盖。
7. **结构树同步**：`Docs/Guide/project-structure.md` 的 26-12 日志清单补登本日志文件名。

## 四、修改原因与影响范围

保证本批 205 文件可以「一个正式版本、一条可追溯日志链」提交，并消除审查确认的残留缺陷。影响范围：范围选择器空态诊断文案（二维/三维共用纯函数）、发布文档（README/CHANGELOG/日志/Docs 树）。不触及底图链路、导出序列化、PNG 校验、鉴权、配额与部署面；前批已修复行为本轮仅复核确认，未重复改动。

## 五、性能指标

未实测；本次不声明性能变化（诊断清零为常数开销）。

## 六、测试方案

### Agent 已执行

| 范围 / 时间点 | 命令或检查 | 实际结果 |
|---|---|---|
| 暂存快照基线（16:17，修复前） | `npm run typecheck`（vue-tsc --noEmit） | exit 0 |
| 同上 | `npm test`（vitest run） | 30 文件 / 264 例通过 |
| 同上 | `backend/.venv/Scripts/python.exe -m pytest backend/tests -q` | 378 passed + 10 subtests，2 个依赖弃用警告（anyio/Starlette，未增删依赖） |
| 同上 | 7 项门禁（StructureTree/ConfigRegistry/VersionConsistency/DomainDeps/Documentation/VueParadigm/UiConventions） | 全通过（前端树 827=827、后端 119=119、TODO 40 项无漏索引、84 组件、域依赖 0、配置 172/25 key、UI 0/0/12/761、版本 V3.7.40 三处一致） |
| 修复后定向（16:23） | `npx vitest run tests/extent` | 3 文件 / 54 例通过（含新增诊断快照回归） |
| i18n 完整性 | 脚本核验 extent/提示词预设 17+8 组键在 zh-CN/en-US 齐全 | 0 缺失 |
| 收尾全量复跑（修复 + 文档归并后） | typecheck / vitest / pytest / 7 项门禁 / build / 红线扫描 | 见下方「收尾复核」补记 |

### 待用户实机验证

1. 「从图层取范围」：导入一个图层→展开选择器→删除该图层→再展开，空态诊断应显示 受管=0 无范围=0（不再残留旧计数）。
2. 前批已列实机项继续有效：双引擎底图面板联动、含点/带洞多边形的下载与 AI 导出对照、TOC 页签往返保留 CRS/样式、故障 PNG 与正常透明 PNG 回注、上传边界文件四来源与触屏交互。
3. 审阅本日志 Mermaid 图；审查工作区未暂存改动后自行 `git add` 与 `git commit`（Agent 不代执行）。

## 七、变更文件清单（本轮工作区改动，均未暂存）

| 仓库相对路径 | 内容 |
|---|---|
| `frontend/src/domains/common/data-import/utils/extentFromLayers.ts` | 枚举入口清零诊断快照，修复提前返回残留 |
| `frontend/src/domains/common/data-import/utils/extentFromFile.ts` | readText 注释与函数声明分行（格式） |
| `frontend/tests/extent/extentTocSources.test.ts` | 新增诊断快照重置回归 1 例 |
| `README.md` | 三处版本统一为 V3.7.32；版本表恢复 32/31/30 三个正式版本 |
| `Docs/Guide/CHANGELOG.md` | 内部 V3.7.32–40 合并为单一 V3.7.32 正式条目 |
| `Docs/Guide/project-structure.md` | 26-12 日志清单补登本日志 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-extent-source-unification.md` | 补版本归并引注 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-fix-export-extent-layer-command.md` | 补版本归并引注 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-layer-event-forwarding.md` | 补版本归并引注 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-picker-toc-wired.md` | 补版本归并引注 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-unified-symbolization-labeling-research.md` | 补版本归并引注（方案仍待批准） |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-v3732-staged-review-and-consolidation.md` | 顶部补「后续归并更新」指向本日志 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-v3732-final-review-and-release-consolidation.md` | 本日志（新增） |

> 暂存区原有 205 文件改动本轮未触碰其暂存状态；上表修复涉及的两个源文件与一个测试文件在暂存区已有旧版本，本轮为其上的增量修改。**收尾复核发现外部进程已把本轮大部分改动纳入 index（本会话未执行 Git 写操作），仅符号化调研日志的归并引注仍在工作区未暂存**，详见「收尾复核」。

## 八、遗留与风险

1. **共享索引**：收尾复核发现外部进程在会话期间更新了 index（本轮大部分改动已被外部纳入暂存，仅符号化调研日志的归并引注仍未暂存）；本会话未执行 Git 写操作，也未替用户暂存或撤销。若用户其它会话继续改动，提交前请重新核对 `git status`。
2. **实机验收**：浏览器/触屏/WebGL 验收未执行，不能由单测替代；前批日志所列实机步骤仍待用户完成。
3. **既有观察项不变**：超大 GeoJSON 命令输出、历史 CHANGELOG 断链等已登记 `Docs/TODO/bugfix-optimization-plan.md`，本轮未扩大范围。
4. **统一符号化方案**：仍为「待批准」，本批只交付调研文档，业务代码未实施；批准前不得按方案施工。
5. **依赖警告与构建体积提示**：后端 2 个弃用警告、前端 >300 kB chunk 提示维持原状，未增删依赖。

## 九、DoD 核对

- [x] 完整暂存 diff 覆盖审查（代码 + 文档），确认缺陷最小修复，新增逻辑/测试为 TS。
- [x] 日志先分析后实施；README 三处、CHANGELOG、过程日志归并说明、Docs 树同步。
- [x] 无新增配置 key；本会话未执行任何 Git 写操作（外部进程更新 index 的情况已如实记录于「收尾复核」）。
- [x] 定向回归通过（extent 3 文件 / 54 例）；收尾全量复核全绿（前端 265 / 后端 378+10 / 7 门禁 / 构建 / 红线），见「收尾复核」补记。
- [ ] 浏览器/触屏/WebGL 与 Mermaid 人工验收：交由用户。

## 收尾复核（补记，16:27–16:30 实测）

| 检查 | 命令 | 实际结果 |
|---|---|---|
| 前端类型 | `npm run typecheck`（vue-tsc --noEmit） | exit 0 |
| 前端全量单测 | `npm test`（vitest run） | **30 文件 / 265 例通过**（基线 264 + 本轮诊断回归 1） |
| 生产构建 | `npm run build` | exit 0（仍有 >300 kB chunk 体积提示，未提高阈值） |
| 后端全量单测 | `backend/.venv/Scripts/python.exe -m pytest backend/tests -q` | 378 passed + 10 subtests，2 个依赖弃用警告 |
| 改动文件 ESLint | `npx eslint extentFromLayers.ts extentFromFile.ts extentTocSources.test.ts --max-warnings=0` | exit 0 |
| 7 项门禁 | StructureTree / ConfigRegistry / VersionConsistency / DomainDeps / Documentation / VueParadigm / UiConventions | 全通过：前端树 827=827、后端 119=119、TODO 40 项无漏索引、84 组件、域依赖 0、配置 172/25 key、UI 0/0/12/761、**版本一致性 V3.7.32（README 三处 + CHANGELOG，版本表 3 行）** |
| 平台红线 §11.2 | 两条模式扫描（backend / deploy / frontend/src / .github） | frontend/src 35 处命中全部为体积云 `maxRayDistance/maxRayDist*` raymarch 参数（逐条核对属已知误报）；backend / deploy / .github 0 命中；`deploy/.env` 生产危险配置 0 命中 |
| Git 只读复核 | `git status --porcelain`、`git diff --cached` | 见下方「共享索引」说明 |

**共享索引（如实报告）**：本会话全程未执行任何 Git 写命令（仅 status / diff / show / log）。收尾复核发现**外部进程在会话期间更新了 index**：本轮修复与文档改动（含本日志新文件）已被外部 `git add` 纳入暂存区，与前一整合日志记录的「审查期间外部多次更新 index」现象一致。当前工作区仅剩 1 处未暂存差异：`2026-12-13-unified-symbolization-labeling-research.md` 的归并引注（外部暂存快照晚于该文件编辑 2 行）。Agent 未替用户暂存或撤销任何内容；提交前请用户自行核对 `git status` 并决定是否补 add 该文件。