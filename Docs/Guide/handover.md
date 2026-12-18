# WebGIS 交接文档（Handover）

> 目的：让接手者（人或 AI 会话）**半天内具备独立开发能力**。
> 本文只写导航、代码坐标与"别处没写的坑"；细节一律链接既有文档，不重复维护。
> 基线版本：以 [根 README](../../README.md)「项目简介」行为准（本文仅写导航与代码坐标，不硬编码当前版本）· 返回 [根 README](../../README.md)

---

## 1. 三十秒认识项目

前后端分离 WebGIS 平台：**Vue 3 + Vite + OpenLayers(2D) + Cesium(3D)** 前端托管 GitHub Pages；
**FastAPI + Docker** 后端部署 Hugging Face Space（:7860，SQLite 持久化于 `/data`）。
2D/3D 双引擎一键切换，账号体系（邮箱 + Google/GitHub/Hugging Face OAuth）、AI 助手、空间分析、
体积云/风场/洪水三维特效、统一图层管理为核心能力。

## 2. 十分钟跑起来

1. clone 后**只看一个文件**：[`deploy/.env.example`](../../deploy/.env.example)（全部配置 key 的唯一权威清单，分层注释）。
2. Windows 双击 `LocalDev.bat`：自动生成 `deploy/.env`（若缺失，从 `deploy/.env.example` 复制）、跑门禁自检、起 Docker 后端 + Vite 前端并开浏览器（本地开发由 `APP_ENV=development` 读取 `deploy/.env.local`）。
3. 默认账号：游客 `user/123`；管理员 `admin/123456`（本地 dev；生产密码 = HF Secrets 的 `SUPER_USER`）。
4. 手动方式与 HF 生产部署 → [configuration.md](configuration.md)（含「HF Secrets 最小集合」复制清单）。

## 3. 文档地图（哪类问题看哪里）

| 你想… | 看这里 |
|--------|--------|
| 配置/部署/密钥分层 | [configuration.md](configuration.md)（手册）→ [configuration-three-tier.md](../Architecture/configuration-three-tier.md)（运行原理）→ [执行计划（存档）](../TODO/archive/configuration-architecture-plan.md)（演进史） |
| OAuth 登录配置排错 | [oauth-deployment.md](oauth-deployment.md) |
| 找某个文件/理解目录 | [project-structure.md](project-structure.md) → [frontend-structure.md](frontend-structure.md) / [backend-structure.md](backend-structure.md)（唯一权威树，改文件必同步） |
| 理解某功能架构 | `Docs/Architecture/` 现行架构文档（30+ 篇：双引擎/底图/导入/分析/特效/账号/配置/图层管理…），入口见根 README「按意图导航」与 [project-structure.md](project-structure.md) 的 Architecture 段 |
| 查某次改动的来龙去脉 | [CHANGELOG.md](CHANGELOG.md)（版本索引）→ `Docs/LLM_record/<日期>/`（每次任务的完整维护日志：症状/根因/方案/文件清单） |
| 开发规范与流程 | [`AGENTS.md`](../../AGENTS.md) + `Docs/Force_command.md`（先落日志想清楚，再持续执行与验证）+ [dev-conventions.md](dev-conventions.md) |

## 4. 三大核心架构速览（近期落地，接手必读）

### 4.1 三层配置（谁读什么、密钥去哪）

```text
L1 双 env 文件架构（均位于 deploy/）：
  deploy/.env       → 部署环境（git 追踪）：npm run build（mode=production）+ APP_ENV=production 后端读取
  deploy/.env.local → 本地开发（git 追踪）：npm run dev + APP_ENV=development 后端读取
L2 Admin 面板 + SQLite（地图 token 池 / Agent 参数 / 底图 / 公告）→ 运营改，免重启
L3 HF Secrets（SUPER_USER / OAuth secret / SMTP 密码 / API Key）→ 只有后端环境变量可读
```
- 后端**唯一** `os.environ` 读取端：`backend/config/`（catalog 登记表 / load 快照 / runtime L2 覆盖 / public 公开配置）。`load.py` 按 `APP_ENV` 二选一读取 `deploy/.env`（production，默认）或 `deploy/.env.local`（development/dev/local/test）；系统环境变量优先级最高且永不被文件覆盖。
- 前端**唯一** `import.meta.env` 读取端：`src/config/publicRuntime.ts`（基址派生 + 2 个 URL helper：`backendUrl` / `tileProxyUrl`）。通过 `selectiveEnvPlugin`（`vite.config.ts`，`envDir: false`）按 mode 二选一：production 读 `deploy/.env`，其余（development / analyze 等）读 `deploy/.env.local`。
- **新增配置 key 流程**：先登记 `deploy/.env.example` + `backend/config/catalog.py` → 再写代码 → 跑门禁。

### 4.2 Cesium 统一图层管理（3D 数据 ↔ TOC）

- 原则：**元数据入店、句柄留场**——`domains/cesium/stores/cesiumLayers.ts` 只存可序列化元数据；
  Cesium 句柄留在 `domains/cesium/composables/dataImport/useCesiumDataImport.ts` 的 `loadedDataSources`，场景操作经 CesiumContainer 注册的 adapter 回调。
- 数据流：导入 → 容器 watch 差量入店 → 卡片（3D 数据页签）与 TOC「三维数据」分组**双入口同源**；
  TOC 动作按节点 id 前缀 `cesium:` 在 `domains/cesium/layers/toc-adapters/cesiumTocActions.ts` 分流直调 store，2D 链路零耦合。
- 7 类数据（GeoJSON/KML/CZML/SHP/TIF/GLB/3D Tiles）全支持显隐/透明度/重命名/定位/移除；
  显隐透明度的类型适配集中在 `domains/cesium/composables/dataImport/dataSourceDisplay.ts`（一个 switch，加新类型只改这里）。
- 详设与决策记录：[cesium-unified-layer-management.md](../Architecture/cesium-unified-layer-management.md)。

### 4.3 Cesium 三维分析（通视/限高）与功能模块范式

- `domains/cesium/modules/analysis/`：**独立文件夹模块**——分析器类（`heightLimitAnalysis.ts` / `visibilityAnalysis.ts`，注入 getViewer/getCesium，零全局依赖）
  + `analysisModule.ts` 声明式 GUI 控件 + `index.ts` 运行时工厂（懒实例化/分发/销毁）。
- **给 3D 加新功能就抄这个范式**：建文件夹 → 写 `create<X>Module`（controls 数组）→
  在 `domains/cesium/composables/toolModules/useCesiumToolModules.ts` 注册模块与 `handleToolControlChange` 分支 → 面板自动渲染（LilGuiControls）。
  按钮控件 = `type:'button'` + value 为稳定空函数，动作按 controlId 分发。

### 4.4 前端 UI 设计令牌与 Chat/编辑模块（UI/UX 线，接手改界面必读）

- **设计令牌**（`assets/theme.css`）：跨组件浮层 z-index 必用 `--z-*` 六档（禁新增魔数）；
  地图浮层面板框架用 `--panel-*`；新代码字号用 `--fs-*`；颜色一律主题变量（绿/蓝双主题联动）。
- **Chat 模块**：容器只编排（软取消 requestSeq/工具两轮/打字机），展示归 4 子组件 + 3 composable；
  会话持久化 `chat:history:v1`；配置对象 provide/inject 共享。
- **几何编辑**：`useGeometryEdit` 覆盖全矢量托管图层（路线/栅格/WebGL 除外）；TOC 右键「编辑要素」与
  绘制面板 SelectEdit 共用同一引擎；非绘制图层删空保留记录（移除权归 TOC）。
- **用户偏好消费模式**：store 写 runtime 缓存（`webgis_pref_*`）→ 消费方同步读取（零 Pinia、不阻塞初始化）；
  底图优先级恒为 URL 参数 > 用户偏好 > 管理员默认（2D/3D 共用 preset id）。
- 细节与验收清单：[UI/UX 线交接文档](../LLM_record/26-07/2026-07-26/2026-07-26-handover-ui-ux-workstream.md)。

## 5. 高频修改场景 → 代码坐标

| 场景 | 入口 |
|------|------|
| 加后端 API | `backend/api/<域>.py` + `app.py` 挂路由；配置经 `from config import get_settings/get_str` |
| 加底图源 | `domains/common/basemap/definitions/category-*.ts`（**307 条定义 SSOT**，原始 URL + method/correction/proxy 声明，禁硬编码代理前缀；URL 拼装统一走 `definitions/resolveTileUrl.ts`；双引擎加载器：`ol/basemap/loaders/createOlSource.ts` / `cesium/constants/basemapProviderFactory.ts`） |
| 加 3D 工具模块 | §4.3 范式；参数默认值同时登记 catalog/.env.example（若走 env） |
| 改 2D TOC 行为 | `domains/ol/stores/useLayerStore.ts`（树）/ `domains/common/layer-tree/components/TOCPanel.vue`（动作）/ `domains/ol/stores/layer/layerTreeBuilder.ts`（节点契约） |
| 改 Admin 面板 | `domains/common/user/components/AdminControlPanel.vue` + `backend/api/admin.py`；L2 对照表见 configuration.md |
| 改 Agent/LLM | 后端 `api/agent_chat/`（密钥解析链：DB 池 ▸ env）；前端 `domains/common/chat/`（`components/` 容器编排 + `composables/` 配置/会话/意图 + `agent/` 执行器） |
| 改主题/面板样式 | `frontend/src/assets/theme.css` 令牌（--z-\*/--panel-\*/--fs-\*）；面板接入范式抄 `domains/ol/components/DrawPanel.vue` |
| 改账号中心/偏好 | `domains/common/user/components/`（壳 + tabs）；新偏好项按 §4.4 消费模式接入 |
| 版本号 | 只改根 README 三处（简介/表首/页脚），Vite 构建时自动注入 `__APP_VERSION__` |

## 6. 门禁与验收流程（每次改动后）

1. **改码前先落日志**：将本次目标、根因/方案与验收标准先写入 `Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-topic.md`（禁止边做边想）。
2. 运行仓库 7 项门禁：`CheckConfigRegistry.py`、`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`。
3. 前端跑 `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build`；后端跑 `uv run pytest -q`。
4. 验证通过后向日志回填实测结果与改动清单；若属发版级交付，按 `Force_command.md` §4.2 同步 README 版本三处与 CHANGELOG 顶部条目。
5. **git 提交由用户本人执行**，Agent/协作者只准备变更并附建议 commit message。

## 7. 别处没写的坑（血泪清单）

- **Cesium/OL 对象绝不进 Vue 响应式**（ref/reactive/Pinia state）——深代理会崩性能甚至崩场景。
  模式：元数据进店，句柄用模块级 Map/WeakMap 或 `markRaw`/`toRaw`。
- **`deploy/.env` 与 `deploy/.env.local` 双文件架构**：两个文件都提交 git（L1 不涉密），`deploy/.env` = 部署环境，`deploy/.env.local` = 本地开发；
  Vite 通过 `selectiveEnvPlugin` 按 mode 二选一，后端 `load.py` 按 `APP_ENV` 二选一（不是叠加）；系统环境变量（compose environment / HF Secrets）优先级最高。
  改 `APP_ENV` 等后端值需**重建容器**。
- **tileset 透明度与材质模式互写 style**：语义为"最后操作生效"，透明度拉回 100% 会清 style 还原。
- **JSDoc 注释里别写 `*/`**（如 `vis*/limit*`）——会提前终止块注释，ESLint 报 Invalid character。
- **多会话并行开发时版本号常撞车**：以 CHANGELOG 先占者为准，后完成的任务顺延一号并在日志备注；
  写记录前先 `grep 当前版本 README.md` 复核（README 可能在你读写之间被并行会话推进）。
- **挂载盘上 git/npm 命令很慢**：沙盒/CI 中避免 `git status` 全量扫描，ESLint 分批跑。
- **Cowork 挂载盘禁止 rm/mv，`.git` 目录只读**：删除/改名类操作走「新建文件 + 标注 DEPRECATED + 给用户 git 命令」
  模式，由用户本机执行；超时被杀的 git 命令可能残留 `.git/index.lock`，需用户手动删。
  沙盒跑 ESLint 用 `node node_modules/eslint/bin/eslint.js`（`.bin` 垫片不可用）。
- **域边界与 barrel**：前端已领域化（`frontend/src/domains/{ol,cesium,common}`），跨域依赖由 `CheckDomainDeps.py` 与 ESLint `no-restricted-imports` 守护（common ↛ cesium/ol，cesium ↛ ol，ol ↛ cesium）；旧 `composables/map/features` barrel 已随重构清除，`src/composables/index.ts` / `src/utils/index.ts` 仅留兼容导出。新增模块按所属域归档并同步 `frontend-structure.md`；ESM `export *` 重名会**静默丢弃**——改 barrel 前先做导出名核验。
- **属性表 revision 契约不变式**：图层内容级变更必须**整体重赋值** `item.features` 数组（触发注册表
  revision 递增 → attrStore 快路径），就地改属性会静默失效（注册表注释有说明）。
- **容器瘦身 factory 抽离模式**（V3.4.29 日志）：依赖注入；晚声明依赖用 getter 延迟解析；工厂参数在
  调用点求值——**逐一核对 TDZ**（函数声明提升可依赖，const 不行）。
- **admin/user 是保留账号**：禁绑 OAuth；管理员角色按用户名归一化，DB 角色字段不被信任。

## 8. 已知边界与待办

- **待实机回归**（沙盒无法跑 vite/uvicorn，静态验证已过）：统一图层管理双入口互通、矢量透明度反复调节、
  三维分析两工具、`npm run build` 产物域名扫描——各任务日志的「测试方案」节有逐条清单。
- **类型检查**：`npx vue-tsc --noEmit` 于 2026-12-17（V3.7.39）实测 **0 错误**（`package.json` 的 `typecheck` 已切换 `vue-tsc`）。若他机复现模块解析类报错，先比对 `node_modules` 与平台，再判断是否本次新引入。
- **候选增强**（未排期）：分析结果导出、Demo 库剩余候选（odFlyLine 飞线/buildingShade 白膜）、矢量透明度覆盖非 Color 材质。
  （TOC 三维节点属性表已由 `domains/cesium/layers/toc-adapters/cesiumAttrDataset.ts` 接入共享 `attrStore` 属性表。）

---

*本文随重大架构变化更新（更新时在 CHANGELOG 留痕）；日常改动看维护日志即可。*
