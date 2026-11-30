# 2026-11-30 暂存区 Code Review 与版本整合（V3.7.19）

- **日期与时间**：2026-11-30 13:00
- **任务等级**：L2（Code Review + Bug 修复 + 版本整合 + 文档同步）

## 一、问题分析

**核心症状**：暂存区累积 26 个文件、+1761/-261，包含 V3.7.19–V3.7.26 共 8 个内部迭代号的版本记录，README 版本表膨胀到 8 行（规范要求恒定 3 行），CHANGELOG 逐条罗列过程迭代。

**根本原因**：多轮移动端 UI 精修各自升版本号、各自写 CHANGELOG 条目，未做批次归并；令牌化重构时删除了配套的溢出保护规则。

**受影响模块**：`LayerControlPanel.vue`（移动端布局）、`README.md`、`CHANGELOG.md`、`.github/traffic.json`、`backend/uv.lock`。

## 二、Code Review 发现

### 已修复：窄屏展开态溢出（真实回归 Bug）

- **症状**：窄屏面板高度由 `calc(...)=125px` 固定，但 V3.7.25 令牌化时删除了原 `:has()` 规则。
- **复现路径**：移动端选「自定义瓦片服务」底图，或在 Cesium 引擎展开 3D overlay 开关 → `.custom-url-wrapper` / `.cesium-overlay-toggles` 追加到面板底部，总内容超过 125px，在固定高度容器内溢出。
- **修复**：恢复 `.layer-switcher:has(.custom-url-wrapper), .layer-switcher:has(.cesium-overlay-toggles) { height: auto; }`，与 `margin-top:8px` 配套。

### 已核验，无需修改

| 项 | 判定依据 |
|---|---|
| 桌面布局顺序 | `.mobile-toolbar` 用 `display:contents`、桌面 order 1/2/3 与基线一致；506 行 diff 中 order 仅在窄屏覆盖 |
| 分享复制兜底 | `fallbackCopyViaExecCommand` 内部失败时 `throw`，冒泡到 `handleShareView` 外层 catch → 正确展示失败提示，不误报成功 |
| WMS `crs` 字段 | `definitions/types.ts:67` 已声明 `crs?: string`，类型合法 |
| 折叠箭头语义 | `ChevronsRight` 收起 / `ChevronsLeft` 展开，与用户已确认的设计一致 |
| 死键清理 | `shareText` / `sharePlaceFallback` / `shareResolving` 全仓无残留引用 |
| `layerManageButtonRef` | `.ts:158` 定义、`.ts:590/774` 引用、`.vue:61` 挂载，链路完整 |

### 记录但不修（风险项）

- **httpx 0.28.1 → 0.29.0**：`backend/uv.lock` 单独升级但 `pyproject.toml` 仍为 `httpx>=0.24.0`（约束兼容）。属依赖更新，不属本批功能改动；未越权回退，已在 CHANGELOG 第 10 条如实记录。
- **`.github/traffic.json`**：CI 自动生成的访问统计数据（截至 2026-11-26），非代码逻辑，保留。

## 三、版本整合

按仓库 V3.7.18 / V3.7.17 归并先例，将 V3.7.19–V3.7.26 共 8 个迭代号整合为唯一 **V3.7.19**：

- `README.md` 三处：简介版本号、版本演进表（恒 3 行：V3.7.19 / 18 / 17）、页脚。
- `Docs/Guide/CHANGELOG.md`：8 个条目合并为 1 个 V3.7.19 条目，分三节（图层面板重构 / 分享与统计 / 底图与依赖），保留 7 份过程日志链接。
- 各过程日志文件名与内容不迁移、不改写，作为追溯链。

## 四、影响范围

前端 OL/Cesium 图层面板触屏表现、TopBar 分享、51.la 统计口径、WMS 请求参数；文档版本记录。后端业务代码、数据源注册零改动。

## 五、解决方案

- **Bug 修复**：恢复 `:has()` 溢出保护，令牌化与展开态兼容。
- **版本整合**：沿用 V3.7.18 先例——唯一版本号 + 过程日志追溯链 + CHANGELOG 分节归并。
- **未采用**：把 8 个版本号全部删除重写日志（违反「不改写历史日志」规范）；回退 httpx 升级（超出本次任务范围）。

## 六、性能指标

未实测（本次为代码审查 + 样式回归修复，无性能相关改动）。

## 七、测试方案

**Agent 已执行**：
- `python Scripts/CheckStructureTree.py`：772 文件无漂移
- `python Scripts/CheckConfigRegistry.py`：161 key 全绿（B1–B4 / F1–F3）
- `python Scripts/CheckVueParadigm.py frontend/src`：73 组件通过
- `python Scripts/CheckDomainDeps.py frontend/src`：跨域依赖 0
- `npx vue-tsc --noEmit`：无报错
- 平台红线自查：§11.1 禁项模式串检索 `backend/` `deploy/` `frontend/src/` `.github/` 无命中；`deploy/.env` 生产基线三项未被破坏
- `git status --short`：确认暂存区 26 文件，工作区改动仅为本次 Code Review 修复 + 文档整合

**待用户实机验证**：
1. 设备模式 390×844 / 360×780 / 320×720 展开图层面板，确认四枚图标等分、无横向滚动、激活态天蓝高亮。
2. 选「自定义瓦片服务」底图，确认面板高度自动撑开、内容不溢出。
3. Cesium 引擎展开 3D overlay 开关，确认面板不溢出。
4. 点击分享，确认剪贴板为含 `s=1` 的视图链接、地址栏未变。
5. F12 Network 中移动地图，确认不再新增 `collect-v6.51.la` 请求。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 恢复窄屏 `:has()` 溢出保护规则 |
| `README.md` | 版本归一 V3.7.19，版本表恢复恒 3 行 |
| `Docs/Guide/CHANGELOG.md` | 8 个迭代条目合并为 1 个 V3.7.19 条目 |

## 九、遗留与风险

- 浏览器实测未完成（本地无游客令牌链路），不声称视觉复核通过。
- httpx 升级与 traffic.json 数据保留，需用户确认是否纳入本批提交。
- 未执行任何 Git 写操作，所有改动以工作区变更呈现，供用户审阅后自行暂存/提交。

## 🔁 交接块

- **本次版本**：V3.7.19（2026-11-30）
- **任务等级**：L2
- **一句话结论**：暂存区 8 个迭代号归并为唯一 V3.7.19，修复窄屏展开态溢出回归，六门禁全绿。
- **改动文件**：见第八节
- **日志路径**：`Docs/LLM_record/26-11/2026-11-30/2026-11-30-staged-code-review-v3.7.19.md`
- **门禁结果**：结构树 ✅ / 配置登记 ✅ / `vue-tsc` ✅ / Vue 范式 ✅ / 域依赖 ✅ / 平台红线 ✅
- **待用户操作**：审阅工作区改动 → 自行决定暂存 → 按下方 message 提交 → 实机复验五项。
- **遗留与风险**：浏览器实测未完成；httpx 与 traffic.json 需用户确认归属；未动 Git。
