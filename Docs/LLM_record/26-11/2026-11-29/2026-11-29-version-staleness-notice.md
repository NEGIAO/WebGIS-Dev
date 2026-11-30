# 2026-11-29 版本过期提醒（后端供数 + 前端比对）

- **日期与时间**：2026-11-29 16:08
- **任务等级**：L2（功能开发，跨前后端 ≥3 文件协同，含 Mermaid 图）
- **任务来源**：用户提出「前后端构建从 README 提取版本号并推送，版本经 URL 注入；希望后端核对用户 URL 版本，不一致时通知前端 message 提醒刷新」，并在方案讨论后明确选择 **B 路线：后端供数 + 前端比对**。

---

## 一、问题分析

### 核心症状

用户已打开的前端标签页可能长期停留在旧 bundle：后台部署了新版本，用户不刷新则一直使用旧功能；URL 里虽有 `?v=`，但没有任何代码比对它，也没有任何提醒机制。

### 根本原因（三条链路实测）

1. **前端链路完整**。`frontend/vite.config.ts:100-124` 构建期用 `/当前版本[^\d]*(\d+\.\d+\.\d+)/` 从根 README 提取版本，注入 `__APP_VERSION__`（当前 `V3.7.17`）。`frontend/src/main.ts:21` 启动即调用 `injectAppVersionToUrl()`（`appVersionQuery.ts:40-78`），把纯数字版本写入 URL search 的 `v` 参数。该值是**只写不读**：全仓无业务代码读取 `?v=` 做比对。
2. **后端版本号源在容器里是坏的**。`backend/app.py:290-300` `_read_app_version()` 在**运行时**读 `Path(__file__).resolve().parent.parent / "README.md"`。容器内 `app.py` 位于 `/app/app.py`，实际解析为 `/README.md`；但 `deploy/Dockerfile` 运行时阶段（第 46 行起）**没有 COPY README.md**，只有 `web-build` 阶段第 31 行拷到 `/src/README.md`。因此线上后端 `app.version` 恒为回退值 `V0.0.0`。此外 `/api/info:632` 把 version 硬编码为 `0.1.0`，`pyproject.toml` 也是 `0.1.0`，三处不一致。
3. **无版本检测基础设施**。全仓无 Service Worker / PWA，无版本轮询，无「新版本可用」提示。`nginx.conf` 对 `/assets/` 设 `expires 1y + immutable`、对 `/index.html` 与 `/` 设 `no-cache`，哈希资源靠文件名换版。因此「旧 bundle 残留」的真实场景是**用户开着页面不刷新**，而非协商缓存失效。

### 受影响模块

- 后端：`deploy/Dockerfile`（运行时镜像内容）、`backend/app.py`（公开配置出口）
- 前端：`src/domains/common/app/`（新增版本检查能力层）、`src/main.ts`（启动接入）、`src/locales/{zh-CN,en-US}/misc.ts`（提示文案）
- 文档：根 README、CHANGELOG、前端结构树、本日志

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 纯前端 | 复用落地页 `fetchAppVersion()` 直连 GitHub raw README 比对 | 零后端/部署改动 | 「最新」是已提交版本而非已部署版本，部署未完成时误报；依赖 GitHub 可达性 | 弃用 |
| **B 后端供数 + 前端比对** | 修 Dockerfile 让后端读到 README；`/api/config/public` 输出 `app.version`；前端比对自身 `__APP_VERSION__` | 「最新」= 同一容器实际部署版本，无误报；无新端点、无新配置 key；复用已有公网配置出口 | 需重新部署后端镜像 | **选定** |
| C 后端判定 | 客户端上报 URL 版本，后端比对后返回是否刷新 | 判定集中 | 必须先修后端版本源；多一次往返；判定逻辑劈成两半 | 弃用 |

### 选定方案的关键决策

1. **比对源用 `__APP_VERSION__` 而非 URL `?v=`**。URL 参数是构建常量写入的派生值、且用户可手改；直接比对 bundle 内常量更短、更可靠。`?v=` 注入逻辑保留不动，继续承担展示与排查用途。
2. **版本字段挂在 `/api/config/public` 而非新建端点**。该端点已被前端统一基址覆盖（`publicRuntime.ts:148-152` 明确以其为例），无认证要求，且**不新增配置 key**——不触碰 `.env.example` / `catalog.py`，`CheckConfigRegistry` 无需新增登记。
3. **数字分段比较，不用字符串比较**。`V3.7.9` 与 `V3.7.17` 字符串序会把 9 判为大于 17。
4. **前端只提醒、不自动刷新**。toast 设 `duration: 0`（`useMessageIslandMotion.ts:91-97` 确认 `<=0` 不注册自动关闭），由用户点击关闭；同一远端版本在 sessionStorage 内只提醒一次，避免打扰。
5. **静默降级**。后端未部署/超时/返回 `V0.0.0` 或版本不可解析时，一律跳过提醒，不产生误报、不污染控制台以外的界面。

### Mermaid 图（实施后数据流）

```mermaid
flowchart LR
    R["根 README.md<br/>V3.7.17 (SSOT)"] -->|"构建期正则提取"| FE["vite.config.ts<br/>__APP_VERSION__"]
    R -->|"运行时文件读取"| BE["app.py<br/>_read_app_version()"]
    FE -->|"main.ts 启动注入"| URL["URL ?v=3.7.17<br/>(仅展示)"]
    FE -->|"bundle 内常量"| CHK["useAppVersionCheck.ts<br/>数字分段比对"]
    BE -->|"FastAPI app.version"| PUB["/api/config/public<br/>data.version"]
    PUB -->|"fetch no-store 8s 超时"| CHK
    CHK -->|"remote > local"| MSG["useMessage.warning<br/>持久 toast + sessionStorage 去重"]
    FR["Dockerfile 运行时阶段<br/>COPY README → /README.md"] -.->|"修复 V0.0.0 回退"| BE
```

---

## 二、待实施清单

1. `deploy/Dockerfile`：运行时阶段增加 README 拷贝，修复后端版本回退。
2. `backend/app.py`：`/api/config/public` 的 `data` 增加 `version`（取 `app.version`，避免循环导入）。
3. `frontend/src/domains/common/app/useAppVersionCheck.ts`（新建）：纯函数 `parseVersionTuple` / `compareVersions`，异步 `checkAppVersionStale()`。
4. `frontend/src/main.ts`：`router.isReady()` 回调中接入，ensureMessageHost 之后执行。
5. `frontend/src/locales/{zh-CN,en-US}/misc.ts`：新增 `versionCheck` 文案。
6. `frontend/tests/version-check/useAppVersionCheck.test.ts`（新建）：比较函数单测。
7. README 三处版本号 +1、CHANGELOG 顶部、前端结构树登记。

## 三、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `frontend/node_modules/.bin/vue-tsc --noEmit` | exit 0，0 错误 |
| 单测 | `vitest run tests/version-check/useAppVersionCheck.test.ts` | 1 file / 4 tests 通过（含 `3.7.9 < 3.7.17` 数字分段回归） |
| Python 语法 | `python -m py_compile backend/app.py` | 通过 |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 文档 772 · 磁盘 772 · 漏登记 0 · 幽灵 0 |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | 七项全绿（catalog 161 key / 前端 VITE_ 12 个） |
| 平台红线 1–8 | 全仓扫描 + 变更文件精确扫描 | 全仓命中均为 `.venv` 三方包与已知假阳性（`hermes` → `hermite_e` / 云 shader `maxRayDistance`）；**本次变更文件精确扫描 REDLINE-CLEAN** |
| 平台红线 9 | `deploy/.env` 生产基线扫描 | PRODUCTION-BASELINE-OK |

### 待用户实机验证

1. 重新部署后端镜像（`Dockerfile` 变更只有重建镜像才生效），请求 `GET /api/config/public`，确认 `data.version` 为真实版本（如 `V3.7.18`），不再是 `V0.0.0`。
2. 保持一个已打开的旧标签页不刷新，后台部署新版本后等待 `router.isReady()` 触发检查：应弹出持久 toast「检测到新版本 Vx（当前 Vy）。请刷新页面…」；点击关闭后可正常操作。
3. 同一标签页重复刷新（仍为旧 bundle 时）不应重复弹出（sessionStorage 按远端版本去重）。
4. 关闭后端 / 断网时页面启动无异常、无误报提示。
5. 新版本 bundle 加载后（本地与远端版本一致）不再提示。

## 四、遗留与风险

- **版本号归并**：按用户明确指令（§0 优先级 1 豁免 §5），本批暂存区所有改动统一归并为 **V3.7.18**；原并行会话顺延号 V3.7.19 作废，README 三处与 CHANGELOG 顶部均已同步。
- **`/api/info:632` 的 `"version": "0.1.0"` 硬编码未改**：属 §2.5「修 A 发现 B」，不在本次范围，已记录到 `Docs/TODO/bugfix-optimization-plan.md`（P3）。`pyproject.toml:3` 的 `0.1.0` 是包版本、与展示版本无关，保留。
- **结构树条目由并行会话先行补入**：`useAppVersionCheck.ts` 条目在本次编辑前已出现在 `frontend-structure.md:421`（内容准确），本次未重复添加，仅补充了 `tests/version-check/` 说明。
- **后端版本读取仍是运行时文件读取**：容器内现已可读到 `/README.md`；若未来改为多阶段精简镜像，需同步维护该 COPY 语句。前端走构建期注入，两者同源但时机不同，这是设计取舍。
- **提示仅提醒不强制刷新**：用户可忽略提示继续使用旧 bundle；这是刻意选择（避免自动刷新打断编辑/上传），无法做到强制升级。
- **未验证项**：实机双标签页与后端断网场景待用户按上节执行。

## 五、变更文件清单

| 路径 | 说明 |
|---|---|
| `deploy/Dockerfile` | 运行时阶段从 web-build 拷入 README 到 `/README.md`，修复后端版本回退 `V0.0.0` |
| `backend/app.py` | `/api/config/public` 的 `data` 增加 `version`（`app.version`） |
| `frontend/src/domains/common/app/useAppVersionCheck.ts` | 新建：版本解析/数字分段比较纯函数 + `checkAppVersionStale()` 异步检查，持久 toast 与 sessionStorage 去重 |
| `frontend/src/main.ts` | 导入并在 message 宿主就位后调用版本检查 |
| `frontend/src/locales/zh-CN/misc.ts` / `en-US/misc.ts` | 新增 `versionCheck.staleNotice` 双语提示 |
| `frontend/tests/version-check/useAppVersionCheck.test.ts` | 新建：4 项解析/比较单测 |
| `README.md` | 版本三处统一为 V3.7.18，版本演进表首行为本批归并摘要 |
| `Docs/Guide/CHANGELOG.md` | 顶部 V3.7.18 归并条目（含版本提醒与底图扩充两部分） |
| `Docs/Guide/frontend-structure.md` | 补 `tests/version-check/` 说明（`useAppVersionCheck.ts` 条目由并行会话补入） |
| `frontend/src/domains/common/basemap/basemapPresets.ts` | Code Review：5 条 NASA 注记/要素预设 stack 由 `[label, imagery]` 改为 `[imagery, label]`（底→顶语义） |
| `frontend/src/domains/cesium/constants/basemapProviderFactory.ts` | Code Review：WMS 透传 `dimensions`，并按版本选择 `crs`/`srs` 参数名，与 OL 对齐 |
| 本日志 | 本次任务完整分析与交接记录 |
