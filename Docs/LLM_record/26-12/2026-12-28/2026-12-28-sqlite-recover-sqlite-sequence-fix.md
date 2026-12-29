# 修复 SQLite `.recover` 自动恢复因 `sqlite_sequence` 保留表报错回退老备份

- **日期**：2026-12-28
- **状态**：已完成（本地自动化验证通过；HF Space 线上恢复待手动执行）
- **类型**：Bug Fix（SQLite 自动恢复逻辑重建链路）

## 1. 背景与根因

- **生产现象**（2026-12-28 HF Space 日志）：
  - 启动时 `/data/webgis_auth.db` 正常（`rows=23397`，完整校验通过）；
  - 18:07:13 与 18:07:31 连续两次检测到损坏并触发自动恢复（`3e9dfb06`、`3c7726bf`）；
  - `method=dump` 因损坏页未能导出有效核心表（`rows=0`）失败；
  - `method=recover`（`sqlite3 <db> ".recover --ignore-freelist"`）导出 SQL 后导入新库均报：
    ```text
    recover import failed: Parse error near line 8: object name reserved for internal use: sqlite_sequence
    ```
  - 两个逻辑重建方法全部失败后，兜底逻辑 `_restore_from_previous_verified_backup()` 只能回退到最近一份历史已验证备份 `2026-12-11`（`rows=21005`），导致线上数据版本回退半个月。
- **直接根因**：
  - 项目 auth 库多张表使用 `INTEGER PRIMARY KEY AUTOINCREMENT`，SQLite 会在 `sqlite_master` 中维护内部表 `sqlite_sequence`。
  - `.recover --ignore-freelist` 会直接输出 `CREATE TABLE sqlite_sequence(name,seq);`（即便脚本开头有 `PRAGMA writable_schema = on;`，SQLite 仍拒绝执行该 DDL 并报 `object name reserved for internal use: sqlite_sequence`）。
  - `backend/core/sqlite_recovery/sql_ops.py` 的 `normalize_dump_transaction()` 仅将独立行的 `ROLLBACK;` 替换为 `COMMIT;`，未跳过 `.recover` 产物中的 `CREATE TABLE sqlite_sequence(...)` 保留表定义。
- **验证事实（本地 `sqlite3 3.50.2` 复现）**：
  - 导入含 `BEGIN; PRAGMA writable_schema = on; CREATE TABLE sqlite_sequence(name,seq); ...` 的 SQL 确实返回 `rc=1` 与 `Parse error ... object name reserved for internal use: sqlite_sequence`；
  - 注释/移除该 `CREATE TABLE sqlite_sequence(...)` 语句后，只要脚本包含 `AUTOINCREMENT` 建表语句，SQLite 会自动创建 `sqlite_sequence`，后续 `DELETE FROM sqlite_sequence;` / `INSERT ... INTO sqlite_sequence ...;` 正常执行并保留自增序列（`rc=0`，`integrity_check=ok`）。

## 2. 受影响模块与方案设计

保持最小改动面，不改变 `normalize_dump_transaction()` 的既有签名与语义：

1. **`backend/core/sqlite_recovery/sql_ops.py`**
   - 新增 `_RESERVED_SEQUENCE_TABLE_STMT` 正则与 `sanitize_recover_sql(raw_sql: bytes) -> Tuple[bytes, int]`：
     - 仅匹配行首锚定的独立 `CREATE TABLE [IF NOT EXISTS] [<schema>.]sqlite_sequence (...);` 语句（支持单行/多行、大小写不敏感、可选引号 `` " `` / `` ` `` / `[...]` 及 `main.` 前缀）；
     - 不误伤字符串字面量内的文本（如 `INSERT INTO logs VALUES('CREATE TABLE sqlite_sequence(name,seq);');`）；
     - 将命中的语句逐行注释为 `-- [sqlite-recovery] skipped reserved internal table: ...`，保持原换行符（LF/CRLF）与行号不变，便于排查 `recover_cleaned.sql`。
     - 保留后续 `DELETE FROM sqlite_sequence;` / `INSERT ... INTO sqlite_sequence ...;`，以维持 `AUTOINCREMENT` 序列值不回退。
2. **`backend/core/sqlite_recovery/orchestrator.py`**
   - 在 `_attempt_logical_rebuild()` 中，对 `method == "recover"` 在 `normalize_dump_transaction()` 之后调用 `sanitize_recover_sql()`；
   - 将移除计数记录到 `attempt["reserved_table_removals"]`，命中时打 `INFO` 日志。
3. **`backend/core/sqlite_recovery/__init__.py`**
   - 导出 `sanitize_recover_sql` 与 `_RESERVED_SEQUENCE_TABLE_STMT`，保持包出口一致。
4. **`backend/tests/test_sqlite_recovery.py`**
   - 新增 `sanitize_recover_sql` 单元测试：
     - 匹配标准 `CREATE TABLE sqlite_sequence(name,seq);`（单行/多行、`IF NOT EXISTS`、引号与 `main.` 前缀）并保留 CRLF 与行号；
     - 不误伤 SQL 字符串字面量中的 `CREATE TABLE sqlite_sequence(...)`；
   - 新增真实 `sqlite3` CLI 导入验证测试：
     - 构造含 `CREATE TABLE sqlite_sequence(name,seq);`（置于 `CREATE TABLE users ... AUTOINCREMENT` 之前，模拟生产第 8 行报错）的 `.recover` 样本，先验证原始 SQL 导入确实报错，再经 `sanitize_recover_sql` 处理后导入成功、`integrity_check == ok`、数据与 `sqlite_sequence` 完整保留；
   - 新增 `recover_sqlite_database()` 编排测试（mock `_run_export` 让 `dump` 失败、`recover` 输出含 `CREATE TABLE sqlite_sequence(name,seq);` 的真实可导入 SQL），确认端到端成功走通 `method == "recover"`，不再跌回 `previous_verified_backup` / `empty_fallback`，且 `manifest` 记录 `reserved_table_removals == 1`。

## 3. 验收标准

- `sanitize_recover_sql` 正确注释行首 `CREATE TABLE ... sqlite_sequence(...)` 且不破坏行号、CRLF 或普通 SQL 字符串。
- 端到端 `recover_sqlite_database` 在 `dump` 失败 + `recover` 含 `CREATE TABLE sqlite_sequence(name,seq);` 场景下成功恢复并记录 `reserved_table_removals`。
- `backend` `uv run pytest tests/test_sqlite_recovery.py -q` 与全量/相关后端测试及仓库门禁通过。
- **需线上/手动验证**：部署到 HF Space 后，对已归档的 2026-12-28 损坏库（`3e9dfb06` / `3c7726bf`）实测恢复结果。

## 4. 变更文件清单

- `backend/core/sqlite_recovery/sql_ops.py`
- `backend/core/sqlite_recovery/orchestrator.py`
- `backend/core/sqlite_recovery/__init__.py`
- `backend/tests/test_sqlite_recovery.py`
- `Docs/LLM_record/26-12/2026-12-28/2026-12-28-sqlite-recover-sqlite-sequence-fix.md`

## 5. 验证结果

### Automated Verified

- `cd backend && uv run pytest tests/test_sqlite_recovery.py -q` → **18 passed**（1 warning，1.04s）
  - 含新增 `sanitize_recover_sql` 单行/多行/引号/`main.` 前缀与行号/CRLF 保留测试
  - 含新增文本字面量与同行多语句不误伤测试
  - 含新增真实 `sqlite3 3.50.2` CLI 导入回归测试（原始 SQL 复现 `object name reserved for internal use: sqlite_sequence` 失败，清洗后 `rc=0`、`integrity_check=ok`、数据与 `sqlite_sequence` 序列值 `42` 保留）
  - 含新增 `recover_sqlite_database()` 端到端编排测试（`dump` 失败 + `recover` 含 `CREATE TABLE sqlite_sequence(name,seq);` + 存在历史 backup 时，成功走通 `method="recover"`，未回退老备份，manifest 记录 `reserved_table_removals == 1`）
- `cd backend && uv run pytest -q` → **811 passed, 2 failed, 53 subtests passed**（11.43s）；2 个失败均在无关用例 `tests/test_quota_status_and_boundaries.py`（`registered_limit`: `100000 != 1000`，未改动，疑与本地配置/既有基线有关）
- `python Scripts/CheckStructureTree.py --quiet` → 通过（漏登记 0 · 幽灵条目 0 · 同名计数漂移 0）
- `python Scripts/CheckDocumentation.py --quiet` → 通过（后端结构树 207/207 · TODO 索引 46/46）
- `python Scripts/CheckArchGuardrails.py --quiet` → 通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0）

### Needs Real-Device / Manual Verification

- 部署更新到 HF Space 后，确认自动恢复遇到 `.recover` 导出的 `CREATE TABLE sqlite_sequence(...)` 时能直接恢复成功；
- 对已归档的 2026-12-28 快照（`3e9dfb06` / `3c7726bf`）仍需手动核对 `integrity_check` 与行数并替换主库。
