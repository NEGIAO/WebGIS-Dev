# 2026-12-01 全关联文档同步至代码状态（V3.7.23）

## 日期与时间
2026-12-01 14:41

## 任务等级
L2（常规 · 跨文档一致性同步）

## 问题分析

**核心症状**：README 重构完成后，用户要求检查所有关联文档并同步到 12-01 实际代码状态。盘点发现多处漂移。

**根本原因**：文档分散维护，版本升级与功能迁移时未全量同步；`Docs/README_EN.md` 自 V3.6.42（2026-11-07）起未更新。

**受影响模块**：`Docs/README_EN.md`、`Docs/Guide/{faq,handover}.md`、`Docs/Architecture/agent-capability-system.md`、`backend/README.md`、`frontend/README.md`、中英文根 README 版本三处、CHANGELOG。

**漂移证据**：
| 文档 | 漂移内容 | 实际代码状态 |
|---|---|---|
| `Docs/README_EN.md` | V3.6.42 / OL 10.5 / Cesium 1.132 / 91 presets / 548 docs | V3.7.22 / OL 10.11 / Cesium 1.146 / 214 presets / 762 docs |
| `backend/README.md` | Google 瓦片代理、通用 `/proxy/*`、GCJ-02 纠偏、`/api/download/*`、裸 uvicorn | 仅 15 组 `/api/*`；代理仅四类白名单；下载与纠偏已迁出；不支持裸 uvicorn |
| `frontend/README.md` | Node 18+ / npm 9+ / AI「三层降级」/「八大功能架构」 | Node 20 LTS+ / npm 10+ / 三种 Key 模式 / 26 篇架构文档 |
| `Docs/Guide/faq.md` | Vue 3.3 / Vite 5 / OL 8 / Pinia 2.1 / Vue Router 4.2 | Vue 3.5.44 / Vite 8.3.5 / OL 10.11 / Pinia 4.1 / Vue Router 5.4 |
| `Docs/Guide/handover.md` | 基线版本 V3.4.46 硬编码 | 应指向根 README SSOT |
| `Architecture/agent-capability-system.md` | 硬编码「现行版本 V3.7.17」 | 应指向根 README SSOT |

**候选方案对比**：
| 方案 | 优点 | 缺点 |
|---|---|---|
| A. 只改版本号 | 最快 | 技术栈与路由错误仍在，误导读者 |
| B. 按代码事实全量同步现行文档（选定） | 消除所有漂移；保留历史追溯 | 改动面较大（9 文件） |
| C. 全仓所有 md 逐篇核对 | 最彻底 | 762 篇含 600+ 历史日志，按 §6 不可改写，且超出本次范围 |

**选定方案与理由**：B。用户明确要求「依据当前实际代码同步到 12.1 日状态」；B 覆盖全部现行文档，同时遵守日志不可改写约束。

## 修改内容

1. `Docs/README_EN.md` 按中文版结构与代码事实完整重写（597 → 274 行），含第七张建筑抓取图、16 段结构、31 个有效链接。
2. `backend/README.md` 能力清单按 `backend/api/` 实际路由重写；已迁出的下载/纠偏 API 示例以 HTML 注释保留追溯；裸 uvicorn 改为 Docker 运行。
3. `frontend/README.md` Node/npm 版本与 AI Key 模式修正；中英文「八大功能架构」措辞统一。
4. `Docs/Guide/faq.md` 技术栈全量更新（前端 10 项 + 后端 8 项），Q&A 四处修正。
5. `Docs/Guide/handover.md` 基线版本改为 SSOT 链接写法。
6. `Docs/Architecture/agent-capability-system.md` 硬编码现行版本改为 SSOT 链接写法。
7. 中英文 README 版本三处同步 V3.7.22 → V3.7.23；版本演进表新增 V3.7.23、删 V3.7.20，恒定 3 行。
8. CHANGELOG 追加 V3.7.23 条目。

## 修改原因
消除文档与实际代码的漂移，避免新用户与 AI Agent 依据过时文档做出错误判断（如调用已删除的 `/api/download/*`、按 Node 18 配置环境）。

## 影响范围
文档层：两份根 README、一份 CHANGELOG、两份 Guide、一份 Architecture、前后端 README、本日志。不涉及业务代码、配置 key、部署清单（HF Space metadata 与「开头不可改变」警告原文保留）。

## 解决方案

**事实基准**（均实际读取，未臆造）：
- `frontend/package.json`：Vue 3.5.44 / Vite 8.3.5 / OL 10.11.0 / Cesium 1.146.0 / Rapier 0.21.0 / Three 0.186.1 / Pinia 4.1 / Vue Router 5.4
- `backend/pyproject.toml`：FastAPI ≥0.100 / Python ≥3.11 / Shapely ≥2.0 / PyProj ≥3.6 / Rasterio ≥1.3.9
- `backend/api/` 实际路由：`/api/proxy` 仅 amap / nominatim / epsg / ipapi 四类白名单；无 `/api/tile`、`/api/download`、`/proxy/gcj2wgs`
- 根 README 12-01 状态：V3.7.22 → 本次 V3.7.23

**不改写项**：`Docs/LLM_record/` 历史日志（不可改写）、`Docs/Architecture/decisions/` 历史决策、结构树文档中的历史版本沿革注释（属追溯信息，非当前版本锚点）、CHANGELOG 中的历史版本号。

## 性能指标
未实测（纯文档改动）。`Docs/README_EN.md` 597 → 274 行。

## 测试方案

**Agent 已执行**：
- 英文 README 31 个 Docs 相对链接逐条验证存在（0 缺失）
- 后端路由声明 grep 核实（确认无 tile/download/gcj2wgs 路由）
- 中英文 README「当前版本」唯一性检查（vite.config.js 正则读取源）
- 结构树门禁、配置登记门禁、平台红线扫描

**待用户实机验证**：
- 打开中英文 README 确认渲染正常
- 重启 `npm run dev` 确认前端展示版本号为 V3.7.23
- 抽查 backend README 能力清单与线上 API 文档 `/docs` 一致

## 变更文件清单
| 文件 | 说明 |
|---|---|
| `README.md` | 版本三处 V3.7.23；版本演进表更新 |
| `Docs/README_EN.md` | 完整重写至 12-01 状态；版本三处 V3.7.23 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.23 条目 |
| `Docs/Guide/faq.md` | 技术栈与 Q&A 更新 |
| `Docs/Guide/handover.md` | 基线版本改为 SSOT 链接 |
| `Docs/Architecture/agent-capability-system.md` | 现行版本改为 SSOT 链接 |
| `backend/README.md` | 能力清单、路由示例、启动方式纠错 |
| `frontend/README.md` | Node/npm 版本、AI 模式、措辞纠错 |
| 本日志 | 本次 L2 完整记录 |

## 遗留与风险
- `Docs/Guide/CHANGELOG.md` 中仍有历史版本号（V3.6.42 等）及当时对英文版漂移的描述，属历史记录不改写；读者应以其顶部最新条目为准。
- `backend/README.md` 历史 API 示例以 HTML 注释保留，GitHub 渲染时不可见但源码可见，若需彻底清理须用户批准。
- 前端 `package.json` version 仍为 `2.0.0`（未维护），根 README 为真实版本源。
- 英文 README 未包含「这是什么项目」独立折叠块，与中文版结构一致（由「项目详解」折叠块覆盖）。

## 门禁自查

- 结构树门禁：`python Scripts/CheckStructureTree.py` ✅ 文档条目 781 · 磁盘文件 781 · 漏登记 0 · 幽灵条目 0。
- 配置登记门禁：`python Scripts/CheckConfigRegistry.py` ✅ B1–B4、F1–F3 全通过（catalog 162 key · 前端 VITE_ 13 个）。
- 平台红线：内置检索扫描 `{backend,deploy,frontend/src,.github}/**` ✅ 零命中（仅 `maxRayDistance` 已知假阳性，Force_command §11.2 已登记；本次未改后端/部署面）。
- 版本 SSOT：中文 README「当前版本」全文仅 1 处（第 36 行）；V3.7.23 位于中英文各三处（简介 / 版本表首行 / 页脚）；版本演进表恒定 3 行。
- 标签配对：中英文 README 均 details 5/5、p 11/11、div 2/2。
- 链接验证：英文 README 31 个 Docs 相对链接零缺失；中文 README 30 个零缺失。
- HF metadata：`backend/README.md` 前 10 行（frontmatter + 「开头不可以改变」警告）原文保留。
- Git 写操作：未执行。
