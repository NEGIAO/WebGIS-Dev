# 2027-01-01 豁免 GEOREF_TILE_CONCURRENCY 的 B5 默认值漂移检查

## 背景

`python Scripts/CheckConfigRegistry.py`（PR check 配置登记门禁）报出 1 处 `[B5]` 违规：

- `backend/domains/tiles/georef/pipeline_grid_runner.py:224: get_int("GEOREF_TILE_CONCURRENCY") 默认值 8 != catalog 9`

用户明确要求修改门禁规则，不再在 PR check 中检查 `GEOREF_TILE_CONCURRENCY` 的默认值差异。

## 根因与方案

- `backend/config/catalog.py` 中 `GEOREF_TILE_CONCURRENCY` 的默认值为 `9`，而 `pipeline_grid_runner.py` 传入的字面量兜底值为 `8`，触发 `Scripts/CheckConfigRegistry.py` 的 `[B5]` 检查。
- 在 `Scripts/CheckConfigRegistry.py` 中新增 `DEFAULT_DRIFT_ALLOWLIST = {"GEOREF_TILE_CONCURRENCY"}`，仅对该 key 豁免 `[B5]` 字面量默认值一致性检查，其余 `[B1]`–`[B5]`、`[F1]`–`[F3]` 规则保持不变。

## 补充改动：Bot PR 跳过 PR Check 门禁与构建

- 用户明确两个自动化 PR（访问统计 `automation/traffic-stats`、依赖版本更新 `dependabot/*`）不应被 PR Check 的门禁/构建拦截，避免影响 `auto-merge.yml` 自动合并。
- 注意 `Build & Test Check` 是 `main` 分支保护要求的 required check，不能用 `paths-ignore` 彻底不触发（否则会一直卡在 `Expected`）。
- 在 `.github/workflows/pre-check.yml` 开头增加 `Detect bot PR (traffic-stats / dependabot)` 步骤（通过 `env.HEAD_REF` 匹配 `automation/traffic-stats` 与 `dependabot/*`），匹配时设置 `skip=true` 并跳过后续 checkout、Python 门禁、Node 构建步骤，使 `Build & Test Check` 直接快速通过，触发 `auto-merge.yml`。普通人工 PR 仍执行全部检查。

## 验证结果

- `python Scripts/CheckConfigRegistry.py`：通过（EXIT=0，`[B1]`–`[B5]`、`[F1]`–`[F3]` 全部通过）。
- `python Scripts/CheckStructureTree.py --quiet`：通过（EXIT=0）。
- `yaml.safe_load('.github/workflows/pre-check.yml')`：YAML 语法通过，`build-and-test` 共 6 个 steps。
- `python -m unittest Scripts.tests.test_maintenance_gates`：B5 相关单测 `test_config_registry_b2_effective_helpers_and_b5_default_drift` 通过；另有 1 项与本次改动无关的既有失败 `test_portrayal_assets_have_narrow_ui_exemptions`（`inline_svg` 2 != 1），未改动。
