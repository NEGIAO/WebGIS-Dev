# 清理遗留 `canon` 命名与旧文件名，统一改为 `areYouLost`（《Are You Lost》）

> **日期与时间**：2026-12-27（21:15+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过）
> **关联范围**：
> - 重命名 `frontend/src/domains/common/music/data/scores/abMajorPianoScore.ts` → `areYouLostPianoScore.ts`
> - 修改 `frontend/src/domains/common/music/data/trackCatalog.ts`
> - 修改 `frontend/src/domains/common/music/composables/useGlobalMusicEngine.ts`
> - 修改 `frontend/src/domains/common/music/services/globalMusicBridge.ts`
> - 修改 `frontend/src/app/composables/useHeroStatSequencer.ts`
> - 修改 `frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`
> - 修改 `frontend/tests/ui/landingStatItems.test.ts`
> - 修改 `Docs/Guide/frontend-structure.md`
> - **保留不动**：坐标系模块的 `canonical` / `canonicalResolution` 命名及历史 `Docs/LLM_record/` 记录。

---

## 1. 目标与验收标准

早期《卡农》已被《Are You Lost（节选）》替换，但代码与文件名仍保留 `canon`、`CANON_*`、`statTrackCanon` 与 `abMajorPianoScore.ts`。本次一次性彻底清理为语义一致的 `areYouLost` / `ARE_YOU_LOST_*` / `statTrackAreYouLost` / `areYouLostPianoScore.ts`，且不改变任何旋律音高、音色与运行时行为。

- 验收标准：
  - 音乐模块、i18n 与单测中不再存在遗留 `canon` / `statTrackCanon` / `CANON_*` / `abMajorPianoScore`；
  - `vitest`、`typecheck`、`eslint --max-warnings=0` 与 8/8 仓库一致性门禁全部通过（含 `CheckStructureTree`）。

---

## 2. 改动文件清单

- **重命名** `frontend/src/domains/common/music/data/scores/abMajorPianoScore.ts` → `areYouLostPianoScore.ts`（`AB_MAJOR_*` / `buildAbMajorPianoScore` 同步改为 `ARE_YOU_LOST_*` / `buildAreYouLostPianoScore`）。
- **修改** `frontend/src/domains/common/music/data/trackCatalog.ts`：`HeroTrackId`、`CANON_*`、`AB_MAJOR_BUILT`、`id: 'canon'`、`titleKey: 'landing.statTrackCanon'` 统一改为 `areYouLost` / `ARE_YOU_LOST_*` / `statTrackAreYouLost`。
- **修改** `frontend/src/domains/common/music/composables/useGlobalMusicEngine.ts`、`frontend/src/domains/common/music/services/globalMusicBridge.ts`、`frontend/src/app/composables/useHeroStatSequencer.ts`：统一为 `areYouLost` 与 `landing.statTrackAreYouLost`。
- **修改** `frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`：`statTrackCanon` → `statTrackAreYouLost`。
- **修改** `frontend/tests/ui/landingStatItems.test.ts`：同步全部曲目 ID、导出名与断言。
- **修改** `Docs/Guide/frontend-structure.md`：`abMajorPianoScore.ts` → `areYouLostPianoScore.ts`。

---

## 3. 实测验证结果

### Automated Verified

- **遗留扫描**：音乐模块、i18n 与单测中零遗留 `canon` / `statTrackCanon` / `CANON_*` / `abMajorPianoScore`（仅保留聊天模块无关的 JSON canonicalize 局部函数 `chatStreamHelpers.ts`）。
- **定向单测**：`tests/ui/landingStatItems.test.ts` **23/23 通过**，其余 3 个 landing 测试文件 **9/9 通过**（EXIT 0）。
- **类型检查与 ESLint**：`npm run typecheck`、`npx eslint ... --max-warnings=0` 全部通过（EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1086/1086、后端 205/205、TODO 46/46、配置登记、领域依赖 `TOTAL: 0`、Vue 范式 92、UI 约定、版本 `V3.7.60`、架构门禁 `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
