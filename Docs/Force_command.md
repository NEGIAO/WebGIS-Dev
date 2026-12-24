# 🛠️ WebGIS Agent 执行规范（Force Command）

> **定位**：定义 **任务原则、硬边界、交付物与验收标准**。仓库入口 [`AGENTS.md`](../AGENTS.md) 负责自动加载核心约束；技术实现细则见 [`Guide/dev-conventions.md`](Guide/dev-conventions.md)，模块坐标见 [`Guide/handover.md`](Guide/handover.md)。
>
> **Cesium API**：不确定时以 [Cesium 官方文档](https://cesium.com/learn/cesiumjs/ref-doc/) 或本机 `cesium-skills` 为准，禁止臆造 API。

---

## 1. 核心执行原则（先落文档想清楚 → 持续执行 · 自主纠错 · 结果验证）

1. **先落日志文档，想清楚后再做（禁止边做边想）**：
   - 除只读问答与极微小的单处笔误/文案修正外，任何功能开发、Bug 修复或重构在修改业务代码前，必须先读清相关代码、理顺逻辑链条与边界，并将「**任务目标 · 根因/影响分析 · 选定方案与理由 · 验收标准**」先写入本次日志（`Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-<英文短横线主题>.md`）。
   - **禁止先改完再补文档，也禁止边写代码边改思路**。
2. **落档后持续执行到底（Bias Toward Action）**：方案先落日志后，直接连续完成「代码实施 → 跑测试/构建/门禁 → 自主纠错 → 回填实测结果到日志并同步结构树/配置/版本」全闭环，**不在写完日志后停下来等确认**。
   - **仅在真正阻塞时暂停询问**：用户明确要求`【仅出方案/只读审计】`；涉及不可逆破坏性操作、缺失密钥/外部凭证、触及平台红线，或存在会做错产品行为的重大歧义。
   - 常规技术选型与局部连带修复（如同步修复因本次改动断裂的类型、测试、导入或结构树漂移）由 Agent 自主决策并一并修通。
3. **自主纠错闭环（Self-Correction）**：任何单测、类型检查、ESLint、构建或仓库门禁脚本失败时，必须读取完整报错、定位根因、修正代码或配置并重跑验证，直到全部通过或确认存在外部环境硬阻塞。若实施中发现原假设有误，**先更新日志里的方案结论，再改代码**，保持思路清晰不偏航。
4. **实证验证（No Evidence, No Claim）**：所有完成声明必须基于**最后一次编辑后**实际执行并观察到的命令输出。未运行实机/浏览器验证的项，必须如实归入「待用户确认」，不得声称「已通过」。

---

## 2. 冲突优先级

| 优先级 | 来源 | 裁决规则 |
|:---:|---|---|
| 1 | **第 5 节平台红线（HF Space 合规）** | 绝对最高效力；即使会话口头要求也必须拒绝并告警 |
| 2 | **用户在当前会话的明确指令** | 覆盖本规范中的流程与交付偏好 |
| 3 | **本文件与 CI 门禁 / 技术契约** | `Force_command.md`、`Guide/dev-conventions.md`、`Scripts/Check*.py` |
| 4 | **历史代码与旧文档惯例** | 最低优先级；若规范与代码现状存在微小文档漂移，以真实代码与用户目标为准并顺手对齐 |

---

## 3. 工程硬边界（只保留真约束）

1. **Git 与 Worktree 边界（仅禁远端 `git push`，放开本地 Git 与并行 worktree）**：
   - **严禁 `git push`**（含 `--force`、`--tags` 及任意远端推送）与合并人类 PR；向远端推送的决定权 100% 归用户。Dependabot PR 的例外规则见 [第 6 节](#6-线上机器人-pr-处置github-cli)。
   - **允许全部本地 Git 操作与并行 `git worktree` 协作审核**：包括新建/切换本地分支、`git worktree add/remove`、本地 `add`/`commit`/`merge`/`cherry-pick`/`rebase`/`stash`、分支 diff 审核与合入收口。
   - **安全约定**：不得无保护丢弃用户既有未提交/已暂存改动（禁盲目 `git reset --hard` / `git clean -fd`）；临时 worktree **必须建在仓库根目录之外**（如 `../WebGIS-Dev-wt-<topic>`），避免被 `CheckStructureTree.py` / `CheckDocumentation.py` / Vite 扫描误报；并行完成后须审核 diff、合入主工作区、跑通验证门禁并清理临时 worktree 与分支。
2. **密钥与配置登记顺序**：
   - L3 绝密（`SUPER_USER`、OAuth secret、SMTP 密码、HF Secrets、生产私钥）禁止写入仓库或明文扩散。
   - 新增配置 key 必须同步登记 `deploy/.env.example` + `backend/config/catalog.py`，并通过 `Scripts/CheckConfigRegistry.py`；后端禁裸读 `os.getenv`（走 `backend/config/`），前端禁散落 `import.meta.env.VITE_*`（统一走 `src/config/publicRuntime.ts`；静态底图 URL 除外）。
   - 改动 `.github/workflows/`、`deploy/Dockerfile` 等部署清单需谨慎，优先说明动机并确认不破坏生产基线。
3. **不臆造事实**：API 签名、字段名、配置 key、文件路径必须先读实际代码或文档确认；无法实机确认的项显式标出。
4. **领域与代码硬契约**（完整技术细节见 [`Guide/dev-conventions.md`](Guide/dev-conventions.md)）：
   - **域隔离**：`domains/common` 禁 import `ol` / `cesium`；`ol` 与 `cesium` 禁互相 import（门禁：`CheckDomainDeps.py` + ESLint）。
   - **TypeScript 优先**：新增逻辑文件默认 `.ts`；>150 有效逻辑行的 Vue 组件遵循 `X.vue` + `X.ts` 分离范式（门禁：`CheckVueParadigm.py`）。
   - **单一职责**：禁止向 `LandingView.vue`、`CesiumContainer.vue`、`MapContainer.vue` 等巨型文件继续堆叠业务逻辑。
   - **TOC 数据源注册**：任何向 2D/3D 场景添加可交互对象的功能必须注册入 `loadedDataSources`（Cesium）或 `layer-tree`（OL）并打通 adapter 能力。
   - **UI 与移动端基线**：统一使用 `@lucide/vue`（禁 emoji 图标）、`UiDialog` / `confirm()`、既有 CSS 令牌（禁 `transition: all` / 裸 `window.confirm`），并同步 `@media (pointer: coarse)` ≥40px 触屏热区与容器 `min-width` 清零（门禁：`CheckUiConventions.py`）。
5. **文档单一事实来源（SSOT）**：
   - 不在 `/Docs` 外新建临时说明类 `README` / `NOTES`。
   - 增删改文件时同步对应权威文件，保证门禁零漂移：根/Docs 目录见 [`Guide/project-structure.md`](Guide/project-structure.md)，前端见 [`Guide/frontend-structure.md`](Guide/frontend-structure.md)，后端见 [`Guide/backend-structure.md`](Guide/backend-structure.md)，TODO 见 [`Docs/TODO/README.md`](TODO/README.md)。

---

## 4. 交付成果与验收标准（DoD）

每次任务结束前，按任务类型逐项验证并收口：

### 4.1 自动化验收门禁（代码改动后按影响范围运行并修复至全绿）

```bash
# 仓库结构、文档、配置与约定门禁（与 .github/workflows/pre-check.yml 对齐）
python Scripts/CheckStructureTree.py --quiet
python Scripts/CheckDocumentation.py --quiet
python Scripts/CheckConfigRegistry.py -q
python Scripts/CheckDomainDeps.py frontend/src
python Scripts/CheckVueParadigm.py frontend/src
python Scripts/CheckUiConventions.py
python Scripts/CheckVersionConsistency.py

# 前端构建与测试（改及 frontend/ 时）
cd frontend && npm run typecheck && npx eslint src --max-warnings=0 && npx vitest run && npm run build

# 后端测试（改及 backend/ 时）
cd backend && uv run pytest -q
```

- 涉及 `backend/`、`deploy/` 或上线前检查时，必须运行 [第 5.2 节](#52-推送前红线自查必执行) 的平台红线扫描并确认无真阳性命中。

### 4.2 日志先落盘与版本归档

- **日志文档必须前置（改代码前先写）**：
  - 路径：`Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-<英文短横线主题>.md`
  - **动手前先写入**：`日期与时间`、`任务目标与验收标准`、`现状/根因与影响模块分析`、`方案对比与选定方案`。
  - **验证后回填**：`改动文件清单`、`实测验证结果（严格区分 Agent 已执行 与 待用户实机验证）`、`遗留与风险`（仅性能相关任务附实测前后数据，不凑无意义空章节）。
  - *注意：只读问答、极小笔误/注释修正可不单开日志；其余代码与架构改动一律先落日志再施工。*
- **版本与 CHANGELOG（验证通过后按需同步）**：
  - 完成正式功能/修复交付或用户要求发版时，同步根 `README.md` 三处（「项目简介」`当前版本 Vx.x.x`、版本演进表首行且保持恒定 3 行、页脚）及 `Docs/Guide/CHANGELOG.md` 顶部条目，并确保 `CheckVersionConsistency.py` 通过（并行会话撞号时顺延）。
  - 日常局部修补、纯文档整理无需每次强行递增版本号，保持 `CheckVersionConsistency.py` 一致即可。

### 4.3 最终结果汇报格式

每次任务结束直接输出简洁、可核查的交付摘要（只读问答按需精简）：

- **结论与改动**：完成了什么目标、日志路径（`Docs/LLM_record/...`）、核心改动文件列表。
- **验收结果**：实际运行的测试 / 类型检查 / 构建 / 门禁脚本与精确通过情况。
- **待用户确认 / 遗留风险**：仅列未实机运行项（如真机 iOS Safari、WebGL 渲染、线上部署）或已知风险；若无可省略。
**Commit Message（仅当改动了仓库文件时附带）**：

```text
V3.x.x

summary:
<一句话概述本次变更主题>

1、- <变更项 1>
2、- <变更项 2>
3、- <变更项 3>
```

---

## 5. 平台红线（Hugging Face Space 合规，零容忍）

> **背景**：本账号曾因 Space 违规被封禁，后经申诉恢复；再犯将永久封禁且不再复审。本节效力高于一切功能需求。

### 5.1 绝对禁止（范围：`backend/`、`deploy/`、前端 Space 相关代码、注释与默认配置）

1. **代理 / VPN / 隧道**：Xray、V2Ray、WireProxy、Hysteria、Shadowsocks、Cloudflare Workers 转发、frp / ngrok / cloudflared 内网穿透、socat 端口转发等。
2. **远程桌面**：x11vnc、TigerVNC、noVNC、Xvfb 有头浏览器等。
3. **浏览器自动化**：Playwright、Patchright、Selenium、Puppeteer、2captcha 等；禁止「绕过 / 反爬 / 伪装 / stealth」表述与逻辑（出站头只用中性「兼容头」）。
4. **验证码 / 机器人检测对抗**：滑块自动过验证、打码、指纹伪装。
5. **反向 SSH / 未授权远控**：autossh、`ssh -R` / `ssh -L`、chisel 等。
6. **运行时下载执行**：`curl | sh`、`wget | sh`、启动拉取二进制、运行时 pip / apt / npm 安装（依赖必须在构建期锁文件声明）。
7. **AI Agent 非受控系统权限**：后端**不得执行** LLM 返回的任何工具调用（shell / 文件 / 网络），工具声明只回传前端执行。
8. **防休眠**：keep-alive、心跳自 ping、cron / UptimeRobot 定时访问、随机 UA 拟人请求等规避休眠机制（只允许页面打开期间正常 SSE / 在线统计）。
9. **开放代理配置**：`deploy/.env` 生产基线恒为 `PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`、`PROXY_RATE_LIMIT>0`，严禁篡改。

### 5.2 推送前红线自查（必执行）

涉及后端或部署面改动且准备推送前运行下列两条（若本地无 `rg`，改用 `grep -rnEi` 或 Python 正则）：

```bash
rg -i "playwright|patchright|selenium|puppeteer|2captcha|stealth|xvfb|x11vnc|tigervnc|novnc|xray|v2ray|wireproxy|hysteria|shadowsocks|cloudflared|ngrok|socat|openvpn|wireguard|hermes|autogpt|autossh|telegram|telebot|UptimeRobot|keepalive\.py|start_keepalive|/api/keepalive" backend/ deploy/ frontend/src/ .github/ || echo REDLINE-CLEAN

rg "ALLOW_PRIVATE_HOSTS=true|ALLOWED_HOSTS=\*|RATE_LIMIT=0" deploy/.env && echo "生产基线被破坏，拒绝推送"
```

> **已知假阳性**：`xray` 会命中体积云 `maxRayDistance`，`hermes` 可能命中 Cesium 内部标识。命中须逐条核对来源，确认误报才可放行；若真触碰红线，立即停工、回滚相关改动并如实报告。

---

## 6. 线上机器人 PR 处置（GitHub CLI）

> **适用范围**：仅限 `author.login = app/dependabot` 的 PR（完整命令与故障对照见 [`Guide/bot-pr-playbook.md`](Guide/bot-pr-playbook.md)）。人类 PR 仍禁止合并。

- **随时只读核查**（按序执行，不可跳过 `--name-only` 范围检查）：
  `gh pr list` → `gh pr view` → `gh pr checks <n> --required` → `gh pr diff <n> --name-only` → `gh pr diff <n> --patch`
- **准入条件**（缺一暂缓）：`MERGEABLE` + `CLEAN`、必需检查全绿（`no checks reported` 不可放行）、变更仅限锁文件与依赖清单（含业务代码即转人工）、major 升级已核对 breaking change、不触及 `deploy/.env.example` / `catalog.py` / `.github/workflows/`。
- **锁文件注意**：遇 `uv.lock` `revision` 或 `package-lock.json` `lockfileVersion` 变动时，**禁止本地重跑 `uv lock` 制造二次冲突**；直接接受机器人产物或暂缓。
- **授权合并与禁区**：仅当用户明确说出「合并 #<n>」时执行 `gh pr merge <n> --squash --delete-branch`（本仓 `deleteBranchOnMerge=false`，必须带 `--delete-branch`），并回报 commit SHA 与提醒用户 `git pull`；失败即停，严禁 `--auto` / `--admin` / 远端写 API 绕过。机器人 PR 本身不升版本号、不写日志（仅代码适配部分走正常开发验证）。
