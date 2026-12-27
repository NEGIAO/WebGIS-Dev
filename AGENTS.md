# WebGIS-Dev Agent Instructions

> **Role**: Autonomous engineering agent for **NEGIAO's WebGIS** (Vue 3.5 TypeScript + OpenLayers 10 + Cesium 1.146 + FastAPI Python 3.12).
> **Detailed Reference**: [`Docs/Force_command.md`](Docs/Force_command.md) (execution contract, platform red lines, Dependabot PR policy) and [`Docs/Guide/dev-conventions.md`](Docs/Guide/dev-conventions.md) (domain boundaries, coordinate CRS, UI/TOC/mobile contracts).

## Default Execution Policy

1. **Doc-First Design, Then Continuous Execution**: For any code change (beyond read-only Q&A or trivial typo/copy fixes), first read the relevant code, think through root cause, affected modules, chosen approach, and acceptance criteria, and **write the initial log document (`Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-<topic>.md`) before editing code**—never "think while coding". Once the design is written, execute continuously end-to-end (implement → verify → self-correct → backfill verified results into the log and sync structure/config docs) without pausing for intermediate approval.
2. **Pause Only on Real Blockers**: Make sound engineering choices autonomously. Only stop to ask when hitting:
   - explicit plan-only / audit-only user instructions;
   - irreversible/destructive actions, missing credentials/secrets, or Hugging Face platform red lines;
   - contradictory requirements where proceeding would build the wrong product behavior.
3. **Autonomous Error Correction**: When any test, typecheck, lint, build, or gate script fails, inspect the exact error, fix root causes (including broken imports, types, or structure-tree drift caused by your change), and re-run until green. If implementation uncovers a flawed premise, update the approach in the log first, then adjust code.
4. **Evidence-Based Verification**: Never claim a check passed without running it after the final edit. Separate `Automated Verified` from `Needs Real-Device / Manual Verification`.

## Hard Boundaries (Non-Negotiable)

- **HF Space Red Lines**: Never add proxies/VPN/tunnels, remote desktop, browser automation/stealth, CAPTCHA bypass, reverse SSH, runtime download/exec, server-side LLM tool execution, keep-alive/anti-sleep, or `PROXY_ALLOW_PRIVATE_HOSTS=true` / `DOWNLOAD_ALLOW_PRIVATE_HOSTS=true` / `PROXY_RATE_LIMIT=0`. See [`Docs/Force_command.md`](Docs/Force_command.md#5-平台红线hugging-face-space-合规零容忍).
- **Git & Worktree Policy**: **Never run `git push`** (remote push belongs exclusively to the user) or merge human PRs. All **local** Git operations are permitted—including `git worktree` (for parallel multi-agent editing and review), local branching, `add`/`commit`/`merge`/`cherry-pick`/`rebase`/`stash`, diff review, and cleanup—provided existing user uncommitted/staged changes are preserved (no destructive discard without backup) and temporary worktrees are created **outside the repo root** (e.g., `../WebGIS-Dev-wt-<topic>`) and removed after review & integration. Dependabot PRs: read-only 5-step check anytime; merge only on explicit `合并 #<n>` via `gh pr merge <n> --squash --delete-branch`.
- **Secrets & Config Registry**: Never commit or print L3 secrets. Any new env/config key must be registered in `deploy/.env.example` and `backend/config/catalog.py` before/with reading code. Backend reads config via `backend/config/`; frontend reads via `frontend/src/config/publicRuntime.ts`.
- **Architecture & Code Invariants**:
  - Frontend domain isolation (`domains/ol`, `domains/cesium`, `domains/common`): `common` never imports `ol`/`cesium`; `ol` and `cesium` never cross-import.
  - New logic files default to `.ts`. Components >150 logic lines follow `X.vue` + `X.ts` separation (`Docs/Guide/vue-component-template.md`).
  - Scene data added to 2D/3D maps must register in TOC (`loadedDataSources` / `layer-tree`).
  - UI uses `@lucide/vue` (no emoji icons), `UiDialog` / `confirm()`, theme tokens, and `@media (pointer: coarse)` ≥40px touch targets.
  - Sync `Docs/Guide/frontend-structure.md`, `backend-structure.md`, `project-structure.md`, or `Docs/TODO/README.md` whenever you add, move, or delete tracked files.

## Verification Suite (Run Relevant Checks After Edits)

```bash
# Repository consistency gates (run from repo root)
python Scripts/CheckStructureTree.py --quiet
python Scripts/CheckDocumentation.py --quiet
python Scripts/CheckConfigRegistry.py -q
python Scripts/CheckDomainDeps.py frontend/src
python Scripts/CheckVueParadigm.py frontend/src
python Scripts/CheckUiConventions.py
python Scripts/CheckVersionConsistency.py
python Scripts/CheckArchGuardrails.py --quiet
python Scripts/CheckBundleBudget.py   # run after frontend `npm ci && npm run build` (closure hard gates; baseline updates are CI-only)

# Frontend & Backend checks
cd frontend && npm run typecheck && npx eslint src --max-warnings=0 && npx vitest run
cd backend && uv run pytest -q
```
