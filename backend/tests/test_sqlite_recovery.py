import hashlib
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import core.sqlite_recovery as recovery_module
from core.sqlite_maintenance import (
    MAINTENANCE_TABLE,
    record_maintenance_manifest,
    sync_recovery_manifests,
)
from core.sqlite_recovery import (
    SQLiteRecoveryError,
    normalize_dump_transaction,
    recover_sqlite_database,
    sanitize_recover_sql,
    validate_sqlite_database,
)
from api.auth.schema import init_auth_tables_sync


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _initialize_empty_auth_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL
        );
        CREATE TABLE sessions (
            token TEXT PRIMARY KEY,
            username TEXT NOT NULL
        );
        CREATE TABLE system_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )


def _create_auth_fixture(path: Path) -> None:
    conn = sqlite3.connect(path)
    try:
        conn.executescript(
            """
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL
            );
            CREATE TABLE sessions (
                token TEXT PRIMARY KEY,
                username TEXT NOT NULL
            );
            CREATE TABLE system_config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            INSERT INTO users (username, password_hash) VALUES ('alice', 'hash');
            INSERT INTO sessions (token, username) VALUES ('token-1', 'alice');
            INSERT INTO system_config (key, value) VALUES ('admin_contact', 'admin@example.com');
            """
        )
        conn.commit()
    finally:
        conn.close()


class DumpNormalizationTests(unittest.TestCase):
    def test_replaces_standalone_rollback_and_preserves_crlf(self):
        raw = b"BEGIN TRANSACTION;\r\nINSERT INTO t VALUES(1);\r\nROLLBACK;\r\n"
        cleaned, replacements = normalize_dump_transaction(raw)

        self.assertEqual(replacements, 1)
        self.assertEqual(
            cleaned,
            b"BEGIN TRANSACTION;\r\nINSERT INTO t VALUES(1);\r\nCOMMIT;\r\n",
        )

    def test_does_not_replace_rollback_inside_sql_text(self):
        raw = b"INSERT INTO t VALUES('ROLLBACK;');\nCOMMIT;\n"
        cleaned, replacements = normalize_dump_transaction(raw)

        self.assertEqual(replacements, 0)
        self.assertEqual(cleaned, raw)

    def test_sanitize_recover_sql_skips_reserved_sqlite_sequence_ddl(self):
        raw = (
            b"BEGIN;\r\n"
            b"PRAGMA writable_schema = on;\r\n"
            b"CREATE TABLE sqlite_sequence(name,seq);\r\n"
            b'CREATE TABLE IF NOT EXISTS "main"."sqlite_sequence" (\r\n'
            b"  name,\r\n"
            b"  seq\r\n"
            b");\r\n"
            b"DELETE FROM sqlite_sequence;\r\n"
            b"INSERT INTO sqlite_sequence(name, seq) VALUES ('users', 42);\r\n"
            b"COMMIT;\r\n"
        )
        cleaned, removals = sanitize_recover_sql(raw)

        self.assertEqual(removals, 2)
        self.assertEqual(len(cleaned.splitlines()), len(raw.splitlines()))
        self.assertIn(b"-- [sqlite-recovery] skipped reserved internal table: CREATE TABLE sqlite_sequence(name,seq);\r\n", cleaned)
        self.assertIn(b"DELETE FROM sqlite_sequence;\r\n", cleaned)
        self.assertIn(b"INSERT INTO sqlite_sequence(name, seq) VALUES ('users', 42);\r\n", cleaned)

    def test_sanitize_recover_sql_ignores_text_literal_and_packed_line(self):
        raw = (
            b"INSERT INTO logs VALUES('CREATE TABLE sqlite_sequence(name,seq);');\n"
            b"CREATE TABLE sqlite_sequence(name,seq); CREATE TABLE users(id INTEGER PRIMARY KEY);\n"
            b"COMMIT;\n"
        )
        cleaned, removals = sanitize_recover_sql(raw)

        self.assertEqual(removals, 0)
        self.assertEqual(cleaned, raw)

    @unittest.skipUnless(shutil.which("sqlite3"), "sqlite3 CLI is required")
    def test_sanitized_recover_sql_imports_cleanly_in_sqlite3(self):
        recover_sql = (
            b"BEGIN;\n"
            b"PRAGMA writable_schema = on;\n"
            b"PRAGMA foreign_keys = off;\n"
            b"PRAGMA encoding = 'UTF-8';\n"
            b"PRAGMA page_size = '4096';\n"
            b"PRAGMA auto_vacuum = '0';\n"
            b"PRAGMA user_version = '0';\n"
            b"CREATE TABLE sqlite_sequence(name,seq);\n"
            b"CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);\n"
            b"CREATE TABLE sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL);\n"
            b"CREATE TABLE system_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);\n"
            b"INSERT OR IGNORE INTO users(id, username, password_hash) VALUES (5, 'alice', 'hash');\n"
            b"INSERT OR IGNORE INTO sessions(token, username) VALUES ('t1', 'alice');\n"
            b"INSERT OR IGNORE INTO system_config(key, value) VALUES ('k1', 'v1');\n"
            b"DELETE FROM sqlite_sequence;\n"
            b"INSERT INTO sqlite_sequence(name, seq) VALUES ('users', 42);\n"
            b"PRAGMA writable_schema = off;\n"
            b"COMMIT;\n"
        )
        sqlite_cli = shutil.which("sqlite3")
        assert sqlite_cli is not None
        with tempfile.TemporaryDirectory() as temp_name:
            raw_db = Path(temp_name) / "raw.db"
            raw_proc = subprocess.run(
                [sqlite_cli, str(raw_db)],
                input=recover_sql,
                capture_output=True,
                check=False,
            )
            self.assertNotEqual(raw_proc.returncode, 0)
            self.assertIn(b"object name reserved for internal use: sqlite_sequence", raw_proc.stderr)

            cleaned_sql, removals = sanitize_recover_sql(recover_sql)
            self.assertEqual(removals, 1)

            fixed_db = Path(temp_name) / "fixed.db"
            fixed_proc = subprocess.run(
                [sqlite_cli, str(fixed_db)],
                input=cleaned_sql,
                capture_output=True,
                check=False,
            )
            self.assertEqual(fixed_proc.returncode, 0, fixed_proc.stderr.decode("utf-8", "replace"))

            conn = sqlite3.connect(fixed_db)
            try:
                self.assertEqual(conn.execute("PRAGMA integrity_check;").fetchall(), [("ok",)])
                self.assertEqual(conn.execute("SELECT id, username FROM users").fetchall(), [(5, "alice")])
                self.assertEqual(
                    conn.execute("SELECT name, seq FROM sqlite_sequence").fetchall(),
                    [("users", 42)],
                )
            finally:
                conn.close()


class MaintenanceManifestTests(unittest.TestCase):
    def test_record_upserts_one_event(self):
        conn = sqlite3.connect(":memory:")
        try:
            manifest = {
                "event_id": "event-1",
                "database_name": "auth.db",
                "event_type": "sqlite_corruption_recovery",
                "status": "recovery_started",
                "created_at_utc": "2026-07-31T00:00:00+00:00",
                "validation": {"tables": [], "row_counts": {}},
            }
            record_maintenance_manifest(conn, manifest)
            manifest["status"] = "recovery_failed"
            manifest["error_message"] = "synthetic failure"
            record_maintenance_manifest(conn, manifest)
            conn.commit()

            rows = conn.execute(
                f"SELECT event_id, status, error_message FROM {MAINTENANCE_TABLE}"
            ).fetchall()
            self.assertEqual(rows, [("event-1", "recovery_failed", "synthetic failure")])
        finally:
            conn.close()

    def test_sync_imports_json_manifest(self):
        with tempfile.TemporaryDirectory() as temp_name:
            root = Path(temp_name)
            report_dir = root / "auth.corrupted.test"
            report_dir.mkdir()
            manifest_path = report_dir / "auth.recovery.test.json"
            manifest_path.write_text(
                json.dumps(
                    {
                        "event_id": "event-json",
                        "database_name": "auth.db",
                        "event_type": "sqlite_corruption_recovery",
                        "status": "recovery_succeeded",
                        "created_at_utc": "2026-07-31T00:00:00+00:00",
                        "validation": {
                            "quick_check": ["ok"],
                            "integrity_check": ["ok"],
                            "foreign_key_violations": [],
                            "tables": ["users"],
                            "row_counts": {"users": 2},
                        },
                    }
                ),
                encoding="utf-8",
            )

            conn = sqlite3.connect(":memory:")
            try:
                imported = sync_recovery_manifests(conn, root)
                conn.commit()
                row = conn.execute(
                    f"SELECT status, recovered_table_count, recovered_row_count "
                    f"FROM {MAINTENANCE_TABLE} WHERE event_id='event-json'"
                ).fetchone()
                self.assertEqual(imported, 1)
                self.assertEqual(row, ("recovery_succeeded", 1, 2))
            finally:
                conn.close()


@unittest.skipUnless(shutil.which("sqlite3"), "sqlite3 CLI is required")
class AuthEmptyFallbackTests(unittest.TestCase):
    def test_init_auth_tables_accepts_plain_tuple_row_connection(self):
        conn = sqlite3.connect(":memory:")
        try:
            self.assertIsNone(conn.row_factory)
            init_auth_tables_sync(conn)
            conn.commit()
            self.assertIs(conn.row_factory, sqlite3.Row)
            tables = {
                str(row[0])
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            self.assertIn("users", tables)
            self.assertIn("sessions", tables)
            self.assertIn("system_config", tables)
        finally:
            conn.close()


class SQLiteRecoveryIntegrationTests(unittest.TestCase):
    required_tables = ("users", "sessions", "system_config")
    required_columns = {
        "users": ("id", "username", "password_hash"),
        "sessions": ("token", "username"),
        "system_config": ("key", "value"),
    }

    def test_rebuilds_in_temp_storage_and_preserves_all_artifacts(self):
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            original_hash = _sha256(db_path)

            result = recover_sqlite_database(
                db_path,
                required_tables=self.required_tables,
                required_columns=self.required_columns,
                minimum_total_rows=3,
                activate=True,
            )

            self.assertTrue(result.success)
            self.assertTrue(result.snapshot_path.is_file())
            self.assertEqual(_sha256(result.snapshot_path), original_hash)
            self.assertTrue(result.binary_backup_path.is_file())
            self.assertTrue(result.sql_backup_path.is_file())
            self.assertIn("CREATE TABLE users", result.sql_backup_path.read_text("utf-8"))

            validation = validate_sqlite_database(
                db_path,
                required_tables=self.required_tables,
                required_columns=self.required_columns,
                minimum_total_rows=3,
            )
            self.assertTrue(validation.valid, validation.error)

            manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(manifest["status"], "recovery_succeeded")
            self.assertEqual(manifest["source_sha256"], original_hash)
            self.assertEqual(manifest["corrupt_backup_sha256"], original_hash)
            self.assertTrue(manifest["maintenance_record_sync_required"])

            conn = sqlite3.connect(db_path)
            try:
                sync_recovery_manifests(conn, db_path.parent / "recovery_backups")
                conn.commit()
                status = conn.execute(
                    f"SELECT status FROM {MAINTENANCE_TABLE} WHERE event_id=?",
                    (result.event_id,),
                ).fetchone()[0]
                self.assertEqual(status, "recovery_succeeded")
            finally:
                conn.close()

    def test_failed_logical_recovery_activates_verified_empty_fallback(self):
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            original_hash = _sha256(db_path)

            result = recover_sqlite_database(
                db_path,
                required_tables=self.required_tables,
                required_columns=self.required_columns,
                minimum_total_rows=4,
                activate=True,
                empty_fallback_initializer=_initialize_empty_auth_schema,
            )

            self.assertTrue(result.success)
            self.assertEqual(result.method, "empty_fallback")
            self.assertEqual(_sha256(result.snapshot_path), original_hash)
            self.assertTrue(result.binary_backup_path.is_file())
            self.assertTrue(result.sql_backup_path.is_file())

            validation = validate_sqlite_database(
                db_path,
                required_tables=self.required_tables,
                required_columns=self.required_columns,
                minimum_total_rows=0,
            )
            self.assertTrue(validation.valid, validation.error)
            self.assertEqual(validation.row_counts["users"], 0)
            self.assertEqual(validation.row_counts["sessions"], 0)
            self.assertEqual(validation.row_counts["system_config"], 0)

            manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(manifest["status"], "recovery_degraded_empty")
            self.assertTrue(manifest["degraded_mode"])
            self.assertEqual(manifest["recovery_method"], "empty_fallback")
            self.assertEqual(manifest["fallback_reason"], "all logical recovery methods failed")

            conn = sqlite3.connect(db_path)
            try:
                status = conn.execute(
                    f"SELECT status FROM {MAINTENANCE_TABLE} WHERE event_id=?",
                    (result.event_id,),
                ).fetchone()[0]
                self.assertEqual(status, "recovery_degraded_empty")
            finally:
                conn.close()

    def test_activation_validation_failure_restores_original_bundle(self):
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            original_bytes = db_path.read_bytes()
            real_validate = recovery_module.validate_sqlite_database

            def fail_only_active(path, *args, **kwargs):
                if Path(path).resolve() == db_path.resolve():
                    return recovery_module.SQLiteValidationResult(
                        valid=False, error="synthetic active validation failure"
                    )
                return real_validate(path, *args, **kwargs)

            with mock.patch.object(
                recovery_module,
                "validate_sqlite_database",
                side_effect=fail_only_active,
            ):
                with self.assertRaises(SQLiteRecoveryError):
                    recover_sqlite_database(
                        db_path,
                        required_tables=self.required_tables,
                        required_columns=self.required_columns,
                        minimum_total_rows=3,
                        activate=True,
                    )

            self.assertEqual(db_path.read_bytes(), original_bytes)
            manifests = list((db_path.parent / "recovery_backups").rglob("*.json"))
            payload = json.loads(manifests[0].read_text(encoding="utf-8"))
            self.assertEqual(payload["status"], "recovery_failed")
            self.assertIn("synthetic active validation failure", payload["error_message"])

    def test_backup_failure_writes_failure_manifest_without_touching_source(self):
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            original_bytes = db_path.read_bytes()

            with mock.patch.object(
                recovery_module,
                "_copy_source_bundle",
                side_effect=SQLiteRecoveryError("synthetic backup failure"),
            ):
                with self.assertRaises(SQLiteRecoveryError):
                    recover_sqlite_database(
                        db_path,
                        required_tables=self.required_tables,
                        required_columns=self.required_columns,
                        minimum_total_rows=3,
                        activate=True,
                        empty_fallback_initializer=_initialize_empty_auth_schema,
                    )

            self.assertEqual(db_path.read_bytes(), original_bytes)
            manifests = list((db_path.parent / "recovery_backups").rglob("*.json"))
            self.assertEqual(len(manifests), 1)
            payload = json.loads(manifests[0].read_text(encoding="utf-8"))
            self.assertEqual(payload["status"], "recovery_failed")
            self.assertEqual(payload["error_message"], "synthetic backup failure")

    def test_logical_failure_restores_previous_backup_instead_of_empty_db(self):
        """历史验证备份存在时，逻辑恢复失败必须先恢复备份，不能降级为空库。"""
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            old_dir = db_path.parent / "recovery_backups" / "previous_event"
            old_dir.mkdir(parents=True)
            previous_backup = old_dir / "webgis_auth.recovered.previous.backup.db"
            _create_auth_fixture(previous_backup)
            previous_hash = _sha256(previous_backup)

            with mock.patch.object(recovery_module, "_run_export", return_value=1):
                result = recover_sqlite_database(
                    db_path,
                    required_tables=self.required_tables,
                    required_columns=self.required_columns,
                    minimum_total_rows=3,
                    activate=True,
                    empty_fallback_initializer=_initialize_empty_auth_schema,
                )

            self.assertTrue(result.success)
            self.assertEqual(result.method, "previous_verified_backup")
            self.assertEqual(_sha256(result.binary_backup_path), previous_hash)
            validation = validate_sqlite_database(
                db_path,
                required_tables=self.required_tables,
                required_columns=self.required_columns,
                minimum_total_rows=3,
            )
            self.assertTrue(validation.valid, validation.error)
            self.assertEqual(validation.row_counts["users"], 1)

    def test_recover_method_succeeds_when_output_includes_sqlite_sequence_ddl(self):
        """dump 失败而 .recover 输出含 sqlite_sequence 建表语句时，应成功恢复而非回退老备份。"""
        recover_sql = (
            b"BEGIN;\n"
            b"PRAGMA writable_schema = on;\n"
            b"PRAGMA foreign_keys = off;\n"
            b"PRAGMA encoding = 'UTF-8';\n"
            b"PRAGMA page_size = '4096';\n"
            b"PRAGMA auto_vacuum = '0';\n"
            b"PRAGMA user_version = '0';\n"
            b"CREATE TABLE sqlite_sequence(name,seq);\n"
            b"CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);\n"
            b"CREATE TABLE sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL);\n"
            b"CREATE TABLE system_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);\n"
            b"INSERT OR IGNORE INTO users(id, username, password_hash) VALUES (1, 'today_user', 'hash');\n"
            b"INSERT OR IGNORE INTO sessions(token, username) VALUES ('t-today', 'today_user');\n"
            b"INSERT OR IGNORE INTO system_config(key, value) VALUES ('k', 'today');\n"
            b"DELETE FROM sqlite_sequence;\n"
            b"INSERT INTO sqlite_sequence(name, seq) VALUES ('users', 99);\n"
            b"PRAGMA writable_schema = off;\n"
            b"COMMIT;\n"
        )
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)

            old_dir = db_path.parent / "recovery_backups" / "previous_event"
            old_dir.mkdir(parents=True)
            _create_auth_fixture(old_dir / "webgis_auth.recovered.previous.backup.db")

            def fake_export(cli, source, command, sql_path, stderr_path):
                if command == ".dump" and Path(source).name == "corrupt_working_copy.db":
                    sql_path.write_bytes(b"PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nROLLBACK;\n")
                    stderr_path.write_bytes(b"simulated dump failure")
                    return 0
                if command == ".recover --ignore-freelist":
                    sql_path.write_bytes(recover_sql)
                    stderr_path.write_bytes(b"")
                    return 0
                # Verified SQL export of recovered candidate uses real .dump
                proc = subprocess.run(
                    [cli, str(source), command],
                    capture_output=True,
                    check=False,
                )
                sql_path.write_bytes(proc.stdout)
                stderr_path.write_bytes(proc.stderr)
                return proc.returncode

            with mock.patch.object(recovery_module, "_run_export", side_effect=fake_export):
                result = recover_sqlite_database(
                    db_path,
                    required_tables=self.required_tables,
                    required_columns=self.required_columns,
                    minimum_total_rows=3,
                    activate=True,
                    empty_fallback_initializer=_initialize_empty_auth_schema,
                )

            self.assertTrue(result.success)
            self.assertEqual(result.method, "recover")
            manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
            recover_attempts = [a for a in manifest["attempts"] if a["method"] == "recover"]
            self.assertEqual(len(recover_attempts), 1)
            self.assertEqual(recover_attempts[0]["reserved_table_removals"], 1)

            conn = sqlite3.connect(db_path)
            try:
                self.assertEqual(
                    conn.execute("SELECT username FROM users").fetchall(),
                    [("today_user",)],
                )
                self.assertEqual(
                    conn.execute("SELECT seq FROM sqlite_sequence WHERE name='users'").fetchone(),
                    (99,),
                )
            finally:
                conn.close()

    def test_empty_fallback_can_be_disabled(self):
        """显式禁用后，恢复失败必须抛错而不是静默清空主库。"""
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            original_bytes = db_path.read_bytes()

            with mock.patch.object(recovery_module, "_run_export", return_value=1):
                with self.assertRaises(SQLiteRecoveryError):
                    recover_sqlite_database(
                        db_path,
                        required_tables=self.required_tables,
                        required_columns=self.required_columns,
                        minimum_total_rows=3,
                        activate=True,
                        empty_fallback_initializer=_initialize_empty_auth_schema,
                        allow_empty_fallback=False,
                    )

            self.assertEqual(db_path.read_bytes(), original_bytes)

    def test_failed_recovery_keeps_source_bytes_unchanged(self):
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            original_bytes = db_path.read_bytes()

            with self.assertRaises(SQLiteRecoveryError):
                recover_sqlite_database(
                    db_path,
                    required_tables=("table_that_does_not_exist",),
                    minimum_total_rows=1,
                    activate=True,
                )

            self.assertEqual(db_path.read_bytes(), original_bytes)
            manifests = list((db_path.parent / "recovery_backups").rglob("*.json"))
            self.assertEqual(len(manifests), 1)
            payload = json.loads(manifests[0].read_text(encoding="utf-8"))
            self.assertEqual(payload["status"], "recovery_failed")
            self.assertTrue(Path(payload["corrupt_backup_path"]).is_file())


class CorruptionDetectionTests(unittest.TestCase):
    def test_healthy_database_is_not_reported_corrupt(self):
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)
            self.assertFalse(recovery_module.is_sqlite_database_corrupted(db_path))

    def test_integrity_only_failure_is_reported_corrupt(self):
        """quick_check 通过但 integrity_check 失败时必须判定为损坏（索引级损坏）。"""
        with tempfile.TemporaryDirectory() as temp_name:
            db_path = Path(temp_name) / "auth.db"
            _create_auth_fixture(db_path)

            class _Rows(list):
                def fetchall(self):
                    return self

            class _ProbeConnection:
                def __init__(self):
                    self.statements = []

                def execute(self, sql, *args, **kwargs):
                    self.statements.append(sql)
                    if "integrity_check" in sql:
                        return _Rows([("wrong # of entries in index idx_users_email_unique",)])
                    if "quick_check" in sql:
                        return _Rows([("ok",)])
                    raise AssertionError(f"unexpected PRAGMA: {sql}")

                def close(self):
                    pass

            probe = _ProbeConnection()
            with mock.patch.object(recovery_module.sqlite3, "connect", return_value=probe):
                self.assertTrue(recovery_module.is_sqlite_database_corrupted(db_path))

            self.assertTrue(
                any("integrity_check" in sql for sql in probe.statements),
                "完整性检测必须调用 PRAGMA integrity_check，不能只依赖 quick_check",
            )


if __name__ == "__main__":
    unittest.main()
