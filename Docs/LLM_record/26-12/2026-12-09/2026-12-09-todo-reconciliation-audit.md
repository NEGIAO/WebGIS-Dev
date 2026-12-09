# 2026-12-09 TODO 全量核实：已修复 / 待完成 / 需决策三分类

- **日期与时间**：2026-12-09 14:38 ~ 15:20
- **任务等级**：L2（文档核实 + 跨模块缺陷修复 + 门禁补强；无依赖增删、无数据库结构变更、无部署面改动）
- **关联版本**：V3.7.26（与并行会话的 API Key / 管理员配额批次归并为同一版本，见 [CHANGELOG](../../../Guide/CHANGELOG.md)）
- **核实对象**：`Docs/TODO/bugfix-optimization-plan.md`（193 项未勾选 / 102 项已勾选，核实前）

---

## 一、问题分析

### 1.1 核心症状

用户要求「核实文档与实际的 bug，区分已修复与待完成，并修完未完成的」。该规划自 2026-07 滚动维护至今，存在三类失真：

1. **已修未勾**：并行会话修完后未回写状态，`[ ]` 与代码事实相反（如流式候选轮换、`kmz` 透明度、`amapBuildingFetcher` tsc）。
2. **条目失效**：被修对象已重构移除，条目仍描述旧代码（如 `sampledRange` / `balanceData` / `CesiumContainer-*.js` 哈希）。
3. **描述漂移**：条目文字与当前代码不符（如 T8 的 i18n 命名空间文案已被组件改写）。

### 1.2 核实方法

不按 `✅` 数量机械归档（README 已记录该血泪教训），改用**代码存在性 + 可执行门禁**双判据：

| 判据 | 手段 |
|---|---|
| 代码存在性 | `grep` / `Glob` 实测符号、导出、常量、注释是否仍在 |
| 类型与风格 | `npx vue-tsc --noEmit`、`eslint src` |
| 行为回归 | `vitest run`、`pytest` |
| 工程不变量 | `CheckStructureTree` / `CheckConfigRegistry` / `CheckUiConventions` / `CheckVueParadigm` / `CheckDomainDeps` / `check-layer-definitions` |
| 版本 SSOT | 新增 `CheckVersionConsistency.py` 实测 |

### 1.3 受影响模块

`backend/app.py`（版本 + 路由展开）、`backend/api/api_management.py`（今日用量）、`backend/scripts/check_app_import.py`（路由断言）、`frontend/eslint.config.js`（OL 桶禁令）、`frontend/src/**` 6 处 OL 子路径导入、`Scripts/`（新增版本门禁）、`Docs/Guide/*-structure.md`、`Docs/TODO/`。

---

## 二、解决方案

### 2.1 逐项处置

| 类别 | 处置 |
|---|---|
| 已修复 | 在条目上勾选并补「核验依据」（命令 + 实测输出） |
| 条目失效 | 勾选并注明「对象已重构移除」，避免后人按旧路径找代码 |
| 设计决策 | 勾选并写明权衡（如 `location.search` 丢弃是为了让 `cs` 可删除） |
| 确属待办 | 保留 `[ ]`，按「可自主实施 / 需决策 / 需批准」三分类汇总到文末 |
| 可即时修复 | 本轮直接修（见 §2.2） |

### 2.2 本轮实际修复的缺陷

1. **P3-13 `/api/info` 版本硬编码**：改 `app.version`，与 `/api/config/public` 同源。
2. **连带发现（P1 级）**：FastAPI 0.165 起 `include_router()` 改为延迟展开（`_IncludedRouter` 占位），`for route in app.routes` 只能拿到 23 条占位/系统路由，`/api/info` 的接口清单**丢失全部业务路由**；`check_app_import.py` 同时误报「核心路由缺失 `/api/auth/login`」。新增 `_iter_registered_routes()` 递归展开，路由数恢复 126 条。
3. **管理员「今日用量」游客恒 0**：`api_usage_daily.username` 存的是 `quota_subject`（游客为 `guest_uid`），原实现按展示名 `guest_<no>` 查询永远查不到；且游客不在 `users` 表导致角色回落 `registered`、限额口径错。改为先解析身份再查询。
4. **P3-11 端口注册头注释**：改为「端口表 shallowReactive，可晚于首次渲染注册」。
5. **T1 图层管理浮层描边**：`border: 1px solid` → `border: 0` + 环状阴影。
6. **T5 孤儿 env key**：删除 `deploy/.env` 的 `DOWNLOAD_TOKEN_LIFETIME_MINUTES`。
7. **默认缩放 17 两处硬编码**：新增 `DEFAULT_OL_ZOOM`，两处统一引用。
8. **OL 桶导入 6 处**：改子路径，并加 ESLint `no-restricted-imports`（用 `paths` 而非 `patterns`，否则 `ol/geom` 会连 `ol/geom/Polygon.js` 一并命中）。
9. **v-html 告警跨行 disable 失效**：改块级 `eslint-disable` / `eslint-enable`，`eslint src` 归零。
10. **版本一致性**：README 版本表 4 行 → 3 行；新增 `Scripts/CheckVersionConsistency.py`（README 三处 ⇄ CHANGELOG 首条 + 恒定 3 行）。
11. **dev 旧模块图残留**：新增 `npm run dev:reset`。
12. **诊断留痕 / 文档口径**：`__zdebug` 增 `viewSource`；懒加载重试与浏览器文案匹配补适用范围注释。

### 2.3 未做及原因

- **T8 i18n**：`apiManagement` 命名空间文案已与组件漂移（「用户统计」vs「配额消耗」），直接接线会改变可见文案，需先对齐语义。
- **T6 跨层级搜索**：0.5 人日功能开发，非缺陷修复。
- **P3-12 注销 SSE**：需设计身份切换的挂起/恢复语义。
- **在线服务带重叠 / orders 146/150 纠偏**：前者需选型，后者必须实测，均禁止猜测性改动。

---

## 三、修改内容

| 文件 | 说明 |
|---|---|
| `backend/app.py` | `/api/info` 版本改 `app.version`；新增 `_iter_registered_routes()` 展开 `_IncludedRouter` |
| `backend/api/api_management.py` | `_get_user_today_usage_sync` 解析配额主体与角色 |
| `backend/scripts/check_app_import.py` | 路由断言改用 `_iter_routes()` 展开占位 |
| `backend/tests/test_api_usage_subject.py` | 新增：游客映射 / 正式用户直查 / 未知用户降级（3 项） |
| `backend/tests/test_api_info_route_expansion.py` | 新增：占位展开 + 真实 app 核心路由可达（2 项） |
| `Scripts/CheckVersionConsistency.py` | 新增：版本 SSOT 门禁 |
| `frontend/eslint.config.js` | 新增 OL 桶导入 `paths` 禁令（全局 + 三个域块叠加） |
| `frontend/src/domains/ol/**` 等 6 文件 | OL 子路径导入 |
| `frontend/src/domains/common/url-state/urlConstants.ts` | 新增 `DEFAULT_OL_ZOOM` |
| `frontend/src/app/composables/useHomeEngineSwitch.ts` | 引用 `DEFAULT_OL_ZOOM`；`__zdebug` 增 `viewSource` |
| `frontend/src/app/composables/useLazyModules.ts` | 补重试适用范围与文案匹配降级语义 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 浮层改环状阴影 |
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | v-html 块级 disable |
| `frontend/src/domains/cesium/layers/toc-adapters/registerCesiumTreePort.ts` | 头注释订正 |
| `frontend/src/assets/cesium-tool-theme.css` | 删除死令牌 `--ctp-green-alt` |
| `frontend/scripts/reset-vite-cache.mjs` · `frontend/package.json` | 新增 `dev:reset` |
| `deploy/.env` | 删除孤儿 key |
| `Docs/Guide/{project,backend,frontend}-structure.md` | 登记新增脚本 / 测试 / 构建辅助脚本 |
| `Docs/TODO/bugfix-optimization-plan.md` · `Docs/TODO/README.md` | 销项 + 文末三分类汇总 + 计数更新 |
| `README.md` | 版本表收敛回 3 行 |

---

## 四、修改原因

- 已修未勾会让后续会话重复排查，浪费算力并可能「修第二遍」；
- 失效条目会把后人引向不存在的代码路径；
- `_IncludedRouter` 属**静默失效**：接口 200、结构合法，只是内容少了一个数量级，最容易被漏掉；
- 游客用量恒 0 属**静默错数**：管理面板不报错，只是数字永远为零。

---

## 五、影响范围

- **对外 API**：`/api/info` 返回的 `version` 由 `0.1.0` 变为真实发布版本；`endpoints` 由 23 条恢复为 126 条。均为**修正**，字段形状不变。
- **管理面**：游客「今日用量」由恒 0 变为真实值；游客角色由 `registered` 纠正为 `guest`（限额随之取游客配额）。
- **前端构建**：OL 子路径导入不改变运行时行为；ESLint 新增硬规则，后续桶导入会直接报错。
- **不涉及**：数据库结构、部署配置、平台红线项、依赖增删。

---

## 六、性能指标

未实测（本轮以缺陷修复与文档核实为主）。OL 子路径导入的收益在 dev 预打包阶段（避免整个 `ol/geom` 目录进首屏模块图），生产构建原本即可 tree-shake，故无生产性能回归。

---

## 七、测试方案

### Agent 已执行

| 项 | 结果 |
|---|---|
| `npx vue-tsc --noEmit` | ✅ exit 0 |
| `node node_modules/eslint/bin/eslint.js src` | ✅ 0 error / 0 warning |
| `npx vitest run` | ✅ 37 passed / 8 files |
| `pytest -q`（全量，含并行会话用例） | ✅ 234 passed / 0 failed（含本批新增 5 项） |
| `python scripts/check_app_import.py` | ✅ 126 条路由，核心路由齐全，无 `/proxy/*` `/tiles/*` |
| `python Scripts/CheckStructureTree.py` | ✅ 793/793 |
| `python Scripts/CheckConfigRegistry.py` | ✅ 七项全通过（catalog 162 key） |
| `python Scripts/CheckUiConventions.py` | ✅ 四项棘轮持平（84 / 19 / 65 / 990） |
| `python Scripts/CheckVueParadigm.py` | ✅ 75 组件通过 |
| `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 0 违规 |
| `node scripts/check-layer-definitions.mjs` | ✅ 307 定义，stacks resolve |
| `python Scripts/CheckVersionConsistency.py` | ✅ V3.7.26 · 版本表 3 行 |
| `vite build --outDir <临时目录>` | ✅ built in 16.39s |

> 核实中途 `tests/test_admin_quota.py`（并行会话 14:56 落盘）曾因断言尚未实现的配额语义失败 3 项；终态该会话已补齐实现与 mock 隔离，全量 234 passed / 0 failed。

### 待用户实机验证

1. 管理后台 → API 管理 → 用户配额：游客行「今日消耗」不再恒 0，角色显示 `guest`。
2. 浏览器直接访问 `/api/info`：`version` 为当前发布版本，`total_endpoints` 为三位数。
3. 图层管理浮层（OL 右上角）：边缘为环状阴影而非 1px 实线，圆角处无断线。
4. `npm run dev:reset`：清理缓存后固定占用 5173（`predev:reset` 端口守卫生效）。

---

## 八、变更文件清单

见 §三（22 个文件 + 3 个新增测试/脚本）。

---

## 九、遗留与风险

1. **两份路由展开实现等价但未合并**：`app.py::_iter_registered_routes` 与 `check_app_import.py::_iter_routes` 因后者需在缺三方依赖环境独立 import，暂未共用；FastAPI 占位结构再变时需同步两处（已在 V3.7.26 终审日志记录）。
2. **并行会话冲突**：本批期间另一会话持续写入 `README.md`、`CHANGELOG.md`、`Docs/TODO/bugfix-optimization-plan.md` 与管理员配额后端文件，版本号经归并统一为 V3.7.26；后续改同一文件前须复核 mtime。
3. **待决策项未代决**：见 TODO 文末第三节，共 10 项需用户决策、8 项需 L3 批准。
