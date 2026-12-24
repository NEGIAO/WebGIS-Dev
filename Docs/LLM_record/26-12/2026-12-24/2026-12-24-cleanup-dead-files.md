# 清理 6 个无引用前端死文件

- **日期与时间**：2026-12-24 15:08（Asia/Shanghai）
- **基线版本**：`V3.7.45`（承接 `2026-12-24-deep-audit-bugfix-and-perf.md` 末尾待决策项）
- **任务等级**：L1 死代码清理与结构文档同步

---

## 一、任务目标与验收标准

> 注：用户指令为“清理相关的四文件”，结合所附审计文档末尾“6 个无引用死文件（`useCesiumFrameRate.ts`、`useCesiumBeautify.ts`、`actionCodec.ts + orientedShoot.ts`、`tifUtils.ts + tiffWorker.ts`）”，判断“四文件”为拼音输入法对“死文件”的同音误输入，因此清理全部 6 个已实证零外部引用的死文件，不越权改动 `frontend/stats.html`、`protobufjs`、`@loaders.gl/draco`、`UpdateProxyRateLimitRequest`。

1. 删除以下 6 个无外部引用的前端死文件：
   - `frontend/src/domains/cesium/composables/interaction/useCesiumFrameRate.ts`
   - `frontend/src/domains/cesium/composables/scene/useCesiumBeautify.ts`
   - `frontend/src/domains/cesium/modules/planar-route/wpml/actionCodec.ts`
   - `frontend/src/domains/cesium/modules/planar-route/wpml/orientedShoot.ts`
   - `frontend/src/domains/common/data-import/tifUtils.ts`
   - `frontend/src/workers/tiffWorker.ts`
2. 同步 `Docs/Guide/frontend-structure.md` 结构树，移除上述 6 条记录。
3. 同步长期架构文档 `Docs/Architecture/cesium-3d-effects.md` 与 `Docs/Architecture/cesium-planar-route.md` 中指向已删文件的现行描述（不改写 `CHANGELOG.md` 与历史归档文档）。
4. 全部相关门禁与前端检查（`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`typecheck`、`eslint --max-warnings=0`、`vitest run`、`build`）通过。

---

## 二、根因与影响分析

- 经全仓 `git grep`（排除 `Docs/LLM_record` 与 `frontend/stats.html`）及导出符号级检索验证：
  - `useCesiumFrameRate.ts`、`useCesiumBeautify.ts` 仅在自身文件与文档中出现，无任何代码引用。
  - `actionCodec.ts` 与 `orientedShoot.ts` 仅构成内部单向引用（`actionCodec.ts` → `orientedShoot.ts`），无任何外部代码或测试引用。
  - `tifUtils.ts` 与 `tiffWorker.ts` 仅构成内部单向引用（`tifUtils.ts` → `new Worker('../../../workers/tiffWorker.ts')`），无任何外部代码或测试引用。
- 无 `import.meta.glob`、构建脚本、tsconfig 或 vitest 配置引用上述文件。
- 未改动项（留待用户单独决策）：`frontend/stats.html`（旧分析产物）、`frontend/package.json` 中的 `protobufjs` / `@loaders.gl/draco`、`backend/api/admin.py` 中的 `UpdateProxyRateLimitRequest`。

---

## 三、实际改动清单

- **删除（6 个）**：
  - `frontend/src/domains/cesium/composables/interaction/useCesiumFrameRate.ts`
  - `frontend/src/domains/cesium/composables/scene/useCesiumBeautify.ts`
  - `frontend/src/domains/cesium/modules/planar-route/wpml/actionCodec.ts`
  - `frontend/src/domains/cesium/modules/planar-route/wpml/orientedShoot.ts`
  - `frontend/src/domains/common/data-import/tifUtils.ts`
  - `frontend/src/workers/tiffWorker.ts`
- **同步文档（3 个）**：
  - `Docs/Guide/frontend-structure.md`（移除 6 条结构树条目，更新 `shpjs.d.ts` 分支符号）
  - `Docs/Architecture/cesium-3d-effects.md`（更新 `useCesiumBeautify.ts` 现状说明，§9.2 标注已清理）
  - `Docs/Architecture/cesium-planar-route.md`（注明 `actionCodec.ts` 与 `orientedShoot.ts` 已清理及 KMZ 载荷约定）

---

## 四、实测验证结果

### Automated Verified（最后一次编辑后实跑通过）
- `python Scripts/CheckStructureTree.py --quiet` → exit 0（文档条目 914 · 磁盘文件 914 · 漏登记 0 · 幽灵条目 0）
- `python Scripts/CheckDocumentation.py --quiet` → exit 0（后端结构树 147/147 · TODO 索引 46 · 漏索引 0）
- `python Scripts/CheckDomainDeps.py frontend/src` → exit 0（`TOTAL: 0`）
- `python Scripts/CheckVueParadigm.py frontend/src` → exit 0（89 个范式化组件全部通过）
- `python Scripts/CheckUiConventions.py` → exit 0（`z_index: 0, select: 0, inline_svg: 12, hardcoded_hex: 503`）
- `cd frontend && npm run typecheck` → exit 0
- `cd frontend && npx eslint src --max-warnings=0` → exit 0
- `cd frontend && npx vitest run` → exit 0（`Test Files 143 passed (143)`, `Tests 999 passed (999)`, 8.14s）
- `cd frontend && npm run build` → exit 0（8.40s，`index-CGQJdfGw.js` 184.92 kB / gzip 58.21 kB）

### Needs Real-Device / Manual Verification
- 无（本次仅移除零外部引用死文件与同步文档，未改变任何运行时逻辑）。
