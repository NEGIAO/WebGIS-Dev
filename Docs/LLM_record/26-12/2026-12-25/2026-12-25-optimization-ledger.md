# 2026-12-25 工程优化台账（W1–W5）

> 基线提交：`1a7bd36a2`（V3.7.49），工作区干净。  
> **版本归并说明**：本台账记录的两轮共 13 个过程批次（W1-A–W5-A 与 R2-W1–R2-W5）已于 2026-12-25 软重置至暂存区，经 Code Review 定点修复后统一归并为唯一本地版本 **`V3.7.50`**（表中 Commit SHA 仅作历史过程追溯）。  
> 门禁基线：7/7 通过 · 前端 Vitest `148 files / 1057 passed` · 后端 pytest `647 passed, 24 subtests` · `entry_js` gzip `57.68 kB` · `entry_closure` gzip `122.46 kB` · `hardcoded_hex` `435` · 循环依赖前端 `2 SCC` / 后端 `0 SCC`。

| 批次 | 状态 | 基线 → 改后数据 | Commit | 门禁结果 |
|---|---|---|---|---|
| W1-A | done | entry JS `57.68→23.48 kB` (`-59.3%`) / 闭包 `122.46→84.38 kB` (`-31.1%`) / HomeView `276.71→275.98 kB` | `4e861f627` | 8/8 门禁 + Scripts 14 + FE 1060 + BE 647 全绿 |
| W1-B | done | 10×5k 要素全扫 `218.10→9.65 ms` (22.6×); 4 处监听/定时器泄漏修复; HomeView `275.98→276.13 kB` | `43cb22f1a` | 8/8 门禁 + FE 150/1065 全绿 |
| W2-A | done | tracker hb/reconn p95 `0.68→0.006 ms` (114×); visit 写 p95 `12.0→5.1 ms` (`-57.7%`); 公告读 p95 `0.052→0.001 ms` (52×) | `db80097cd` | 8/8 门禁 + BE 650/24 subtests + 红线 CLEAN |
| W3-A | done | FE SCC `2→0`, BE SCC `0`; 删除 `stores/index.ts` 与 `utils/index.ts`; HomeView `276.13→274.61 kB` (`-1.52 kB`) | `0f20f895a` | 8/8 门禁 + FE 151/1070 + BE 650/24 全绿 |
| W3-B | done | 新增 `CheckArchGuardrails.py`（FE/BE SCC=0, barrels=7, inlineVue=0, TS>700=28, PY>850=5）与 `CheckStructureTree.py` 同名计数（修 2 处漂移） | `6eb4d2f4c` | 9/9 门禁 + Scripts 16/16 全绿 |
| W4-A | done | UI 面板 `ui` 压缩状态 + `PanelPort` 接入 5 宿主；`entry_js` `23.48 kB` 零增长；`HomeView` `274.61→276.52 kB` | `1c03ff053` | 9/9 门禁 + FE 152/1086 全绿 |
| W4-B | done | `hardcoded_hex` `435→319` (`-26.7%`); 11/11 coarse ≥40px; 12 面板模板 CJK 清零; `cesium_container` `209.11→208.95 kB` | `a38fc4181` | 9/9 门禁 + FE 153/1089 全绿 |
| W5-A | done (归并入 V3.7.50) | 6 项拍板项+WMS/WMTS 竞态修复+P2 `session_sig`+B5 门禁; FE `157/1103` / BE `664/24` / Scripts `17/17`; `cesium_container` `208.95→208.80 kB`; 文档/代码比 `4.41%` | `7153f3d23` → 归并入 V3.7.50 | 9/9 门禁 + 全量测试/构建 + HF 红线 CLEAN |
| R2-W1 | done | 零 ineffective import 警告; `home_view` `276.51→210.17 kB` (`-24.0%`), `cesium_container` `208.80→190.96 kB` (`-8.5%`), `entry_js` `23.49→23.27 kB`; 3 处运行时代理/监听修复 | `bfdfaef43` | 9/9 门禁 + Scripts 17 + FE 158/1106 + BE 664/24 |
| R2-W2 | done | `admin_overview` p95 `0.288→0.002 ms` (`144×`); `recent_messages` p95 `0.151→0.003 ms` (`50×`); `sse_tools` p95 `3.806→2.759 ms` / 峰值 `-22.7%`; 并发 SQLite `DELETE+FULL` 0 锁错 | `8bcec6da0` | 9/9 门禁 + BE 669/24 + Scripts 17 |
| R2-W3 | done | `TS>700: 28→23`, `PY>850: 5→2`, FE/BE SCC=0; `home_view` `210.17→204.70 kB`, `cesium_container` `190.96→185.35 kB`; 零 ineffective warning | `456fcc20e` | 9/9 门禁 + Scripts 17 + FE 164/1115 + BE 678/24 |
| R2-W4 | done | `hardcoded_hex: 319→172`, PanelPort 三期 (`cesium.mod.*` 44..53 + `float.ol*` + 事件出口), 132 按钮 `type`, 10 模板 i18n; `home_view` `205.28 kB`, `cesium_container` `185.68 kB`, `entry_js` `23.26 kB` | `660dfc940` | 9/9 门禁 + Scripts 17 + FE 164/1118 + BE 678/24 |
| R2-W5 | done (归并入 V3.7.50) | 5 活跃主线盲区单测 (+17 例); TODO 对账; 文档/代码比 `1.52%` (≤15%); HF/SQLite 红线 CLEAN; FE `169/1135`, BE `678/24`, Scripts `17` | `e53e9f31e` → 归并入 V3.7.50 | 9/9 门禁 + 全量测试/构建/红线审计 |
