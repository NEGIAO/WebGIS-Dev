# 2026-12-01 修复 TOC「计算几何属性」菜单项图标缺失

## 日期与时间
2026-12-01 11:35

## 任务等级
L2（Bug 修复，按 `Docs/Force_command.md` §1 判定；单文件小改动不降级）

## 问题分析
- **核心症状**：TOC 图层右键菜单中「计算几何属性」一项左侧没有图标，与其他菜单项视觉不对齐；用户截图已确认（红框标注项文字前留白）。
- **根本原因**：V3.7.26 新增 `CALC_GEOMETRY`（`calc-geometry`）菜单命令时，只在 `contextMenu.ts` 注册了菜单项、在 `commandDispatcher.ts` 注册了分发，`TOCTreeItem.ts` 的 `MENU_ICONS` 精确映射表未同步登记该 key。`resolveMenuIcon()` 依次尝试精确命中、export 前缀、convert 前缀，均未匹配，返回 `null`；模板 `v-if="item.icon"` 因此不渲染 `<component>`，表现为图标位空缺。非 CSS 隐藏、非图标库缺字。
- **受影响模块**：`frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts`（菜单图标解析）；TOC 右键菜单 UI。命令执行、几何量算结果、属性表写入链路均不受影响。

## 解决方案（选型）
- 候选 A：在 `resolveMenuIcon()` 增加 `calc-geometry` 字符串特判 —— 与现有前缀回落风格不一致，且把契约散落在函数里。
- 候选 B（选定）：在 `MENU_ICONS` 精确映射表补一行 `'calc-geometry': Calculator`，并 import Lucide `Calculator` 图标。理由：① 该表是菜单 icon 的单一登记处，新增命令理应在此闭环；② 语义贴切（几何属性计算）；③ `@lucide/vue` 已安装且 `Calculator` 由 `dist/esm/icons/index.mjs` 导出，无需新增依赖；④ 复用既有 `.menu-icon` 样式（13px / currentColor），移动端无新增可点击目标，不触发 `pointer: coarse` 尺寸基线改动。

## 影响范围
前端 TOC 右键菜单图标渲染；后端、数据库、部署面、配置 key 零改动。

## 修改内容
1. `components/TOCTreeItem.ts`：从 `@lucide/vue` 引入 `Calculator`。
2. `components/TOCTreeItem.ts`：`MENU_ICONS` 增加 `'calc-geometry': Calculator`，使该命令精确命中图标映射。

## 修改原因
V3.7.26 的功能实现遗漏了菜单 icon 契约环节，导致同一菜单内出现唯一一项无图标，破坏视觉对齐；用户截图反馈后补齐登记。

## 解决方案（实施结果）
采用候选 B，已按上节选型实施：精确映射表补一行 + 一条 import，共 2 行代码改动，未改函数签名、未新增文件、未引入新依赖。

## 性能指标
不适用（纯 UI 图标渲染修复，无性能相关改动）。

## 测试方案
- **Agent 已执行**：
  - 静态核对：`TOC_MENU_COMMANDS.CALC_GEOMETRY === 'calc-geometry'`（protocol.ts:41）与映射 key 完全一致；
  - 依赖核对：`@lucide/vue/dist/esm/icons/index.mjs` 第 277 行确认导出 `Calculator`；
  - 门禁：`python Scripts/CheckStructureTree.py`、`python Scripts/CheckConfigRegistry.py`；
  - 类型：`node node_modules/typescript/bin/tsc --noEmit` —— **通过（0 错误）**；
  - 构建：`node node_modules/vite/bin/vite.js build` —— **未通过，非代码原因**：4810 模块转换成功，随后在 `prepareOutDir` 清空 `frontend/dist/assets` 时被沙箱批量删除保护（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`，257 个文件 > 阈值 50）拦截。按规范 §2.8 如实记录，未绕过保护、未谎报构建通过。
- **待用户实机验证**：进入 2D 地图 → 对任一矢量图层右键 → 打开菜单，确认「计算几何属性」文字左侧出现计算器图标，与其他项左边缘对齐；点击后量算与属性表弹出行为不变。

## 变更文件清单
| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts` | 补 `Calculator` import 与 `calc-geometry` 图标映射（2 行） |
| `README.md` | 版本号 V3.7.26 → V3.7.27（简介 / 版本表首行 / 页脚三处） |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.27 条目 |
| `Docs/LLM_record/26-12/2026-12-01/2026-12-01-toc-calc-geometry-menu-icon-fix.md` | 本日志 |

## 门禁与验证结果
- `python Scripts/CheckStructureTree.py`：文档条目 780 / 磁盘文件 780，漏登记 0、幽灵条目 0 ✅
- `python Scripts/CheckConfigRegistry.py`：七项全通过 ✅
- `node node_modules/eslint/bin/eslint.js src/domains/common/layer-tree/components/TOCTreeItem.ts`：0 warning / 0 error ✅
- `node node_modules/typescript/bin/tsc --noEmit`：0 错误 ✅
- `node node_modules/vite/bin/vite.js build`：模块转换阶段成功（4810 modules），清空 `frontend/dist/assets` 时被沙箱批量删除保护拦截（257 文件 > 阈值 50），构建产物未生成；非代码错误，未绕过保护。
- 移动端基线：本次仅复用既有 `.menu-icon`（13px / currentColor），未新增可点击目标或调整 glyph 尺寸，`pointer: coarse` 档无需改动。

## 遗留与风险
- 未实机浏览器复验：Agent 仅做静态与构建验证，最终视觉对齐需用户在页面确认。
- 无新增/删除文件，结构树无需同步；无配置 key 变更。
- 本次只修图标显示；顺带发现的其他问题按规范 §2.5 不越权处理。
