# 坐标往返：导出的坐标元数据自动回填为「坐标文件」输入

> **版本归并说明（2026-12-12）**：按用户明确指令，本批暂存区改动统一归并为正式版本 **V3.7.29**。本文正文中的 V3.7.29 为开发期内部迭代号，**不代表已发布版本**（正式版本号一律以根 README 为准）；正文内容不改写，仅作追溯链。归并与 Code Review 记录见 [2026-12-12-v3730-batch-consolidation-and-review.md](../2026-12-12/2026-12-12-v3730-batch-consolidation-and-review.md)。

- **日期与时间**：2026-12-11 15:35
- **任务等级**：L2（前端交互功能增强，跨 4 文件 + 版本与文档同步）
- **版本**：V3.7.28 → **V3.7.29**

---

## 问题分析

**核心症状**：影像坐标往返面板要求用户「导出 PNG → 点『下载坐标文件』→ 到第 3 步再手动选择该 `.georef.json`」三步才具备回注条件，操作冗余。

**根本原因**：第 1 步的 `exportPng()` 已经把坐标元数据拿在手里（`metadataToBlob(result.metadata)` 生成 `metaBlob`，同时写进 `exported` 状态），但第 3 步的 `sidecarFile` 只接受用户通过拖拽/点击选择的 `File`。两个状态之间没有任何连接，等于让用户充当「内存 → 磁盘 → 内存」的搬运工。

**为什么不能省**：外部 AI 平台重编码 PNG 会清掉 `tEXt` 块，后端 `restore` 在缺 sidecar 时会回落到读 PNG 内嵌元数据并直接 400（`图片内未找到坐标元数据，请同时上传 .georef.json`）。因此 sidecar 不是可选装饰，而是该链路成立的必要输入——这也正是「漏做一步就失败」的高频点。

**受影响模块**：`frontend/src/domains/common/data-import/components/GeorefStudio.{ts,vue}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`。

---

## 修改内容

| # | 文件 | 改动 |
|:--:|---|---|
| 1 | `GeorefStudio.ts` | `exportPng()` 成功后，用 `new File([metaBlob], '<base>.georef.json', { type: 'application/json' })` 写入 `sidecarFile`，并置 `sidecarAutoFilled = true` |
| 2 | `GeorefStudio.ts` | 新增 `sidecarAutoFilled` 状态；`acceptFile('sidecar')` 与 `removeSidecar()` 均清除该状态（手动接管即退出自动态） |
| 3 | `GeorefStudio.ts` | 新增 `sidecarAutoHint` computed：把本次导出的 `out_w × out_h` 与 `bbox_4326` 拼进提示，供用户对照手里的图是否同一次导出 |
| 4 | `GeorefStudio.vue` | 坐标文件投放区下方按 `sidecarAutoFilled` 渲染提示；新增 `.field-hint.auto` 样式（主色，区分「系统带入」与普通灰提示） |
| 5 | `locales/zh-CN/misc.ts`、`en-US/misc.ts` | 新增 `georef.sidecarAutoFilled`（带 `{w}`/`{h}`/`{box}`）；`georef.sidecarHint` 改为「本次会话已自动带入，仅刷新/换设备才需下载补传」 |

---

## 修改原因

1. **消除纯流程冗余**：元数据已在内存中，让用户先落盘再上传没有任何技术必要。
2. **降低失败率**：漏传 sidecar 会让回注直接 400，且报错发生在长请求之后（用户已上传、已等待），体验最差。自动回填把这一步从「必须记得做」变成「默认已做」。
3. **不牺牲可控性**：仍然保留「下载坐标文件」按钮（跨会话/换设备时需要）与移除/重选入口，自动态可随时被用户接管。

---

## 影响范围

- **坐标往返链路**：仅前端表单状态；后端 `/api/georef/restore` 契约不变（`metadata` 仍是可选 `UploadFile`）。
- **回注行为**：有 sidecar 时后端以 sidecar 为权威（原本的优先级不变），因此自动回填会让「优先 sidecar」这条路径成为常态——这是设计意图，不是副作用。
- **不影响**：下载面板、PNG 导出与画质档位、`estimate` 预览、其他任何页签。

---

## 解决方案

**方案对比（覆盖策略）**

| 方案 | 行为 | 取舍 |
|---|---|---|
| A. 每次导出无条件覆盖 | 简单 | 会悄悄替换用户手动选择的文件（可能是刻意要拿旧坐标回注新图）→ 违背「不覆盖用户明确输入」 |
| B. 只在空位回填 | 保守 | 同一会话内换档位/改范围再导出时，侧栏仍留旧元数据 → 范围与新图不符，**静默错位** |
| **C. 空位或「上次也是自动回填」时覆盖（选用）** | 兼顾 | 自动值可被自动更新，手动值永不被覆盖 |

**方案对比（防错位）**：① 只提示「已自动带入」——用户无法判断是哪一次导出；② **提示里带 `{w}×{h}` 与 bbox（选用）**——一眼对照手里的图；③ 绑定导出 ID 并在回注时校验——需要后端参与，超出本次范围。

---

## 性能指标

未实测，无性能影响（`new File()` 只是包一层 Blob 引用，不复制字节；提示文案是同步字符串拼接）。

---

## 测试方案

**Agent 已执行**

| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 前端类型 | `npx vue-tsc --noEmit` | 0 错误 |
| 前端 lint | `npx eslint`（4 个改动文件） | 0 问题 |
| i18n 对齐 | 脚本比对 `georef.*` 块键集合 + 扫描 `t('georef.*')` 使用点 | 中英各 50 键、无缺键/多余键，模板与逻辑用到的键全部存在 |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | `OK V3.7.29 · README 三处 + CHANGELOG 一致，版本表 3 行` |
| 结构树 | `python Scripts/CheckStructureTree.py` | `800 条目 / 800 文件 · 漏登记 0` |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | 通过（catalog 164 key） |
| 域依赖 / 范式 / UI 约定 | 三个脚本 | 0 / 76 通过 / 通过（色值 976↓） |

**待用户实机验证**

1. 打开「影像坐标往返」→ 框选 → 导出 PNG，确认**第 3 步的「坐标文件」已自动显示 `<名称>.georef.json`**，并出现蓝色提示（含尺寸与范围）。
2. 不下载任何 JSON，直接用外部平台编辑后的 PNG 回注，确认重建成功（此前会 400「图片内未找到坐标元数据」）。
3. 换一个档位再导出一次，确认提示里的尺寸/范围随之更新（覆盖生效）。
4. 手动选择另一个 `.georef.json`，确认自动提示消失且不会被后续导出覆盖。
5. 点投放区右上角「移除文件」后再导出，确认重新自动回填。

---

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | 导出后自动回填 sidecar、`sidecarAutoFilled` 状态、`sidecarAutoHint` computed |
| `frontend/src/domains/common/data-import/components/GeorefStudio.vue` | 自动回填提示渲染 + `.field-hint.auto` 样式 |
| `frontend/src/locales/zh-CN/misc.ts` | 新增 `sidecarAutoFilled`；改写 `sidecarHint` |
| `frontend/src/locales/en-US/misc.ts` | 同上（英文） |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.29 条目 |
| `README.md` | 三处版本号 + 版本演进表（3 行） |
| `Docs/README_EN.md` | 三处版本号 + 版本演进表（3 行） |
| `Docs/LLM_record/26-12/2026-12-11/2026-12-11-georef-sidecar-autofill.md` | 本日志 |

---

## 遗留与风险

1. **跨会话不保留**：自动回填只存在于当前页面会话（`exported` 是内存状态）。刷新或换设备后仍需用「下载坐标文件」补传——提示文案已明确这一点。
2. **两次导出混用仍可能出错**：用户若导出 A、再导出 B，然后拿 A 的编辑图回注，sidecar 是 B 的 → 范围错位。当前用「提示里带尺寸与范围」让用户自查，属**可发现**而非**可阻止**。彻底解决需要把导出批次与图片绑定（后端在 `restore` 时校验 `bbox` 与图片内容无关，无法自动判定），建议后续若要强约束，改为「导出即生成一次性 token，回注时校验 token 与图片尺寸」。
3. **`sidecarAutoFilled` 不参与 `canRestore`**：回注按钮只依赖图片，语义不变（sidecar 缺失时后端会回落读 PNG `tEXt`）。
