"""Top-level orchestration for conservative SQLite corruption recovery."""

from __future__ import annotations

import sys
import tempfile
import uuid
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Dict, Optional, Sequence, Tuple

from .activation import (
    _activate_candidate,
    _create_and_activate_empty_fallback,
    _restore_from_previous_verified_backup,
)
from .bundle_io import (
    _bundle_fingerprints,
    _copy_bundle_to_local,
    _copy_file_verified,
    _persist_attempt_artifacts,
    _record_manifest_in_candidate,
    _write_manifest,
    _write_manual_recovery_guide,
)
from .models import (
    EmptyFallbackInitializer,
    SQLiteRecoveryError,
    SQLiteRecoveryResult,
    SQLiteValidationResult,
    _BEIJING_TZ,
    _read_text,
    _sha256,
    _utc_iso,
    _utc_stamp,
    logger,
)
from .sql_ops import _import_sql, normalize_dump_transaction, sanitize_recover_sql
from .validation import _find_sqlite_cli


def _pkg():
    return sys.modules["core.sqlite_recovery"]


def _attempt_logical_rebuild(
    cli: str,
    local_source: Path,
    work_dir: Path,
    recovery_dir: Path,
    manifest_path: Path,
    manifest: Dict[str, object],
    short_id: str,
    *,
    required_tables: Optional[Sequence[str]],
    required_columns: Optional[Dict[str, Sequence[str]]],
    minimum_total_rows: int,
    require_foreign_key_clean: bool,
) -> Tuple[str, Path, SQLiteValidationResult, int]:
    """Run .dump then .recover inside local temp storage and return the first valid candidate."""
    pkg = _pkg()
    for method, command in (
        ("dump", ".dump"),
        ("recover", ".recover --ignore-freelist"),
    ):
        raw_sql = work_dir / f"{method}_raw.sql"
        cleaned_sql = work_dir / f"{method}_cleaned.sql"
        export_stderr = work_dir / f"{method}.stderr.txt"
        import_stdout = work_dir / f"{method}_import.stdout.txt"
        import_stderr = work_dir / f"{method}_import.stderr.txt"
        candidate = work_dir / f"candidate_{method}.db"
        attempt: Dict[str, object] = {
            "method": method,
            "command": command,
            "started_at_utc": _utc_iso(),
        }
        logger.info(
            "[DB-RECOVERY:%s] logical rebuild started: method=%s",
            short_id,
            method,
        )
        try:
            export_rc = pkg._run_export(cli, local_source, command, raw_sql, export_stderr)
            raw_bytes = raw_sql.read_bytes()
            cleaned_bytes, replacements = normalize_dump_transaction(raw_bytes)
            reserved_table_removals = 0
            if method == "recover":
                cleaned_bytes, reserved_table_removals = sanitize_recover_sql(
                    cleaned_bytes
                )
                if reserved_table_removals:
                    logger.info(
                        "[DB-RECOVERY:%s] method=recover skipped %d reserved "
                        "sqlite_sequence DDL statement(s)",
                        short_id,
                        reserved_table_removals,
                    )
            cleaned_sql.write_bytes(cleaned_bytes)
            attempt.update(
                {
                    "export_returncode": export_rc,
                    "export_stderr": _read_text(export_stderr),
                    "raw_sql_size": len(raw_bytes),
                    "rollback_replacements": replacements,
                }
            )
            if method == "recover":
                attempt["reserved_table_removals"] = reserved_table_removals
            if not raw_bytes.strip():
                raise SQLiteRecoveryError(f"sqlite3 {command} produced no SQL")

            import_rc = _import_sql(
                cli,
                cleaned_sql,
                candidate,
                import_stdout,
                import_stderr,
            )
            attempt.update(
                {
                    "import_returncode": import_rc,
                    "import_stdout": _read_text(import_stdout),
                    "import_stderr": _read_text(import_stderr),
                }
            )
            if import_rc != 0:
                raise SQLiteRecoveryError(
                    f"{method} import failed: {_read_text(import_stderr)[:500]}"
                )

            validation = pkg.validate_sqlite_database(
                candidate,
                required_tables=required_tables,
                required_columns=required_columns,
                minimum_total_rows=minimum_total_rows,
                require_foreign_key_clean=require_foreign_key_clean,
            )
            attempt["validation"] = asdict(validation)
            if not validation.valid:
                raise SQLiteRecoveryError(
                    f"{method} candidate validation failed: {validation.error}"
                )

            attempt.update(
                {
                    "status": "success",
                    "completed_at_utc": _utc_iso(),
                }
            )
            attempts = manifest["attempts"]
            assert isinstance(attempts, list)
            attempts.append(attempt)
            _persist_attempt_artifacts(work_dir, recovery_dir, method)
            logger.warning(
                "[DB-RECOVERY:%s] candidate verified: method=%s tables=%d rows=%d",
                short_id,
                method,
                len(validation.tables),
                validation.total_rows,
            )
            return method, candidate, validation, replacements
        except Exception as method_error:
            attempt.update(
                {
                    "status": "failed",
                    "completed_at_utc": _utc_iso(),
                    "error": str(method_error),
                }
            )
            attempts = manifest["attempts"]
            assert isinstance(attempts, list)
            attempts.append(attempt)
            _persist_attempt_artifacts(work_dir, recovery_dir, method)
            _write_manifest(manifest_path, manifest)
            logger.warning(
                "[DB-RECOVERY:%s] method=%s failed: %s",
                short_id,
                method,
                method_error,
            )

    raise SQLiteRecoveryError("all logical recovery methods failed")


def recover_sqlite_database(
    db_path: Path,
    *,
    required_tables: Optional[Sequence[str]] = None,
    required_columns: Optional[Dict[str, Sequence[str]]] = None,
    minimum_total_rows: int = 0,
    require_foreign_key_clean: bool = False,
    sqlite_cli: Optional[str] = None,
    activate: bool = True,
    empty_fallback_initializer: Optional[EmptyFallbackInitializer] = None,
    allowed_base_dir: Optional[Path] = None,
    allow_empty_fallback: bool = True,
) -> SQLiteRecoveryResult:
    """Recover from a timestamped backup; all rebuild work runs in local temp storage."""
    pkg = _pkg()
    db_path = Path(db_path).resolve()
    if not db_path.is_file():
        raise SQLiteRecoveryError(f"database to recover does not exist: {db_path}")

    # 路径遍历防护：确保 db_path 位于允许的基目录内
    if allowed_base_dir is not None:
        allowed_base = Path(allowed_base_dir).resolve()
        try:
            db_path.relative_to(allowed_base)
        except ValueError:
            raise SQLiteRecoveryError(
                f"database path {db_path} is outside allowed base directory {allowed_base}"
            )

    cli: Optional[str] = None
    cli_error: Optional[SQLiteRecoveryError] = None
    try:
        cli = _find_sqlite_cli(sqlite_cli)
    except SQLiteRecoveryError as exc:
        cli_error = exc

    detected_dt = datetime.now(_BEIJING_TZ)
    detected_at = _utc_iso(detected_dt)
    stamp = _utc_stamp(detected_dt)
    event_id = uuid.uuid4().hex
    short_id = event_id[:8]
    source_bundle = _bundle_fingerprints(db_path)
    source_main = source_bundle.get("main")
    if source_main is None:
        raise SQLiteRecoveryError(f"database to recover disappeared: {db_path}")
    source_modified_at = str(source_main["last_modified_at_utc"])
    source_size = int(source_main["size"])
    source_hash = str(source_main["sha256"])

    recovery_dir = (
        db_path.parent
        / "recovery_backups"
        / f"{db_path.stem}.corrupted.{stamp}.{short_id}"
    )
    snapshot_path = recovery_dir / (
        f"{db_path.stem}.corrupted.{stamp}{db_path.suffix or '.db'}"
    )
    manifest_path = recovery_dir / f"{db_path.stem}.recovery.{stamp}.json"
    binary_backup = recovery_dir / f"{db_path.stem}.recovered.{stamp}.backup.db"
    sql_backup = recovery_dir / f"{db_path.stem}.recovered.{stamp}.backup.sql"

    recovery_dir.mkdir(parents=True, exist_ok=False)
    manifest: Dict[str, object] = {
        "event_id": event_id,
        "event_type": "sqlite_corruption_recovery",
        "status": "recovery_started",
        "database_name": db_path.name,
        "created_at_utc": detected_at,
        "corruption_detected_at_utc": detected_at,
        "source_last_modified_at_utc": source_modified_at,
        "recovery_started_at_utc": detected_at,
        "recovery_completed_at_utc": None,
        "source_path": str(db_path),
        "source_size_bytes": source_size,
        "source_sha256": source_hash,
        "source_bundle": source_bundle,
        "corrupt_backup_path": str(snapshot_path),
        "corrupt_backup_sha256": None,
        "binary_backup_path": None,
        "sql_backup_path": None,
        "manifest_path": str(manifest_path),
        "sqlite_cli": cli,
        "sqlite_cli_error": str(cli_error) if cli_error else None,
        "attempts": [],
    }
    _write_manifest(manifest_path, manifest)
    logger.error(
        "[DB-RECOVERY:%s] corruption detected at %s; source_mtime=%s; source=%s",
        short_id,
        detected_at,
        source_modified_at,
        db_path,
    )

    corrupt_backup_ready = False

    try:
        pkg._copy_source_bundle(db_path, snapshot_path)
        if _bundle_fingerprints(db_path) != source_bundle:
            raise SQLiteRecoveryError(
                "source changed while the timestamped corrupt backup was being created"
            )
        snapshot_hash = _sha256(snapshot_path)
        manifest.update(
            {
                "status": "corrupt_backup_created",
                "corrupt_backup_created_at_utc": _utc_iso(),
                "corrupt_backup_sha256": snapshot_hash,
            }
        )
        _write_manual_recovery_guide(
            recovery_dir / "MANUAL_RECOVERY.txt",
            snapshot_path,
            detected_at,
            source_modified_at,
            snapshot_hash,
        )
        _write_manifest(manifest_path, manifest)
        corrupt_backup_ready = True
        logger.warning(
            "[DB-RECOVERY:%s] corrupt bundle retained for manual repair: %s sha256=%s",
            short_id,
            snapshot_path,
            snapshot_hash,
        )

        if cli_error is not None:
            raise cli_error
        assert cli is not None

        with tempfile.TemporaryDirectory(prefix=f"sqlite-recovery-{short_id}-") as temp_name:
            work_dir = Path(temp_name)
            local_source = work_dir / "corrupt_working_copy.db"
            _copy_bundle_to_local(snapshot_path, local_source)
            logger.info(
                "[DB-RECOVERY:%s] local working copy ready: %s",
                short_id,
                work_dir,
            )

            chosen_method, chosen_candidate, chosen_validation, chosen_replacements = (
                _attempt_logical_rebuild(
                    cli,
                    local_source,
                    work_dir,
                    recovery_dir,
                    manifest_path,
                    manifest,
                    short_id,
                    required_tables=required_tables,
                    required_columns=required_columns,
                    minimum_total_rows=minimum_total_rows,
                    require_foreign_key_clean=require_foreign_key_clean,
                )
            )

            manifest.update(
                {
                    "status": "candidate_verified",
                    "recovery_method": chosen_method,
                    "rollback_replacements": chosen_replacements,
                    "validation": asdict(chosen_validation),
                    "error_message": None,
                }
            )
            _record_manifest_in_candidate(chosen_candidate, manifest)
            chosen_validation = pkg.validate_sqlite_database(
                chosen_candidate,
                required_tables=required_tables,
                required_columns=required_columns,
                minimum_total_rows=minimum_total_rows,
                require_foreign_key_clean=require_foreign_key_clean,
            )
            if not chosen_validation.valid:
                raise SQLiteRecoveryError(
                    f"candidate failed after audit record: {chosen_validation.error}"
                )
            manifest["validation"] = asdict(chosen_validation)
            _write_manifest(manifest_path, manifest)

            _copy_file_verified(chosen_candidate, binary_backup)
            backup_validation = pkg.validate_sqlite_database(
                binary_backup,
                required_tables=required_tables,
                required_columns=required_columns,
                minimum_total_rows=minimum_total_rows,
                require_foreign_key_clean=require_foreign_key_clean,
            )
            if not backup_validation.valid:
                raise SQLiteRecoveryError(
                    f"persistent binary backup failed validation: {backup_validation.error}"
                )

            local_sql = work_dir / "verified_recovered.backup.sql"
            local_sql_err = work_dir / "verified_sql_export.stderr.txt"
            sql_rc = pkg._run_export(cli, chosen_candidate, ".dump", local_sql, local_sql_err)
            if sql_rc != 0 or not local_sql.stat().st_size:
                raise SQLiteRecoveryError(
                    f"verified SQL export failed: {_read_text(local_sql_err)[:500]}"
                )
            _copy_file_verified(local_sql, sql_backup)
            _copy_file_verified(
                local_sql_err,
                recovery_dir / "verified_sql_export.stderr.txt",
            )
            manifest.update(
                {
                    "status": "verified_backups_created",
                    "verified_backups_created_at_utc": _utc_iso(),
                    "binary_backup_path": str(binary_backup),
                    "binary_backup_sha256": _sha256(binary_backup),
                    "sql_backup_path": str(sql_backup),
                    "sql_backup_sha256": _sha256(sql_backup),
                }
            )
            _write_manifest(manifest_path, manifest)
            logger.warning(
                "[DB-RECOVERY:%s] verified backups ready: binary=%s sql=%s",
                short_id,
                binary_backup,
                sql_backup,
            )

            active_path = binary_backup
            if activate:
                chosen_validation = _activate_candidate(
                    db_path,
                    chosen_candidate,
                    snapshot_path,
                    recovery_dir,
                    event_id,
                    source_bundle,
                    required_tables,
                    required_columns,
                    minimum_total_rows,
                    require_foreign_key_clean,
                )
                active_path = db_path
                logger.warning(
                    "[DB-RECOVERY:%s] recovered database activated: %s",
                    short_id,
                    db_path,
                )

            manifest.update(
                {
                    "status": "recovery_succeeded",
                    "recovery_completed_at_utc": _utc_iso(),
                    "validation": asdict(chosen_validation),
                    "active_path": str(active_path),
                    "activated": activate,
                }
            )

            # The final JSON is synchronized into database_maintenance_events
            # by schema initialization immediately after activation.
            manifest["maintenance_record_sync_required"] = True

            manifest.update(
                {
                    "active_sha256": _sha256(active_path),
                    "binary_backup_sha256": _sha256(binary_backup),
                    "sql_backup_sha256": _sha256(sql_backup),
                }
            )
            _write_manifest(manifest_path, manifest)
            logger.warning(
                "[DB-RECOVERY:%s] recovery completed successfully at %s",
                short_id,
                manifest["recovery_completed_at_utc"],
            )
            return SQLiteRecoveryResult(
                success=True,
                event_id=event_id,
                method=chosen_method,
                source_path=db_path,
                recovery_dir=recovery_dir,
                snapshot_path=snapshot_path,
                active_path=active_path,
                binary_backup_path=binary_backup,
                sql_backup_path=sql_backup,
                validation=chosen_validation,
                rollback_replacements=chosen_replacements,
                manifest_path=manifest_path,
            )
    except Exception as exc:
        # V3.7.16：当前损坏库无法重建时，绝不直接降级为空库。优先激活历史
        # 验证备份；只有调用方显式允许且确实没有可用备份时才走空库降级。
        if corrupt_backup_ready:
            try:
                restored = _restore_from_previous_verified_backup(
                    db_path,
                    event_id=event_id,
                    recovery_dir=recovery_dir,
                    snapshot_path=snapshot_path,
                    manifest_path=manifest_path,
                    manifest=manifest,
                    source_bundle=source_bundle,
                    required_tables=required_tables,
                    required_columns=required_columns,
                    minimum_total_rows=minimum_total_rows,
                    require_foreign_key_clean=require_foreign_key_clean,
                )
                if restored is not None:
                    logger.warning(
                        "[DB-RECOVERY:%s] recovered from previous verified backup; "
                        "empty fallback avoided",
                        short_id,
                    )
                    return restored
            except Exception as backup_restore_error:
                logger.error(
                    "[DB-RECOVERY:%s] previous backup restore failed: %s",
                    short_id,
                    backup_restore_error,
                )

        if allow_empty_fallback and empty_fallback_initializer is not None and corrupt_backup_ready:
            logger.error(
                "[DB-RECOVERY:%s] automatic logical recovery failed; attempting "
                "verified empty auth DB fallback: %s",
                short_id,
                exc,
            )
            try:
                return _create_and_activate_empty_fallback(
                    db_path,
                    cli=cli,
                    stamp=stamp,
                    event_id=event_id,
                    recovery_dir=recovery_dir,
                    snapshot_path=snapshot_path,
                    manifest_path=manifest_path,
                    manifest=manifest,
                    source_bundle=source_bundle,
                    required_tables=required_tables,
                    required_columns=required_columns,
                    require_foreign_key_clean=require_foreign_key_clean,
                    initializer=empty_fallback_initializer,
                    recovery_error=exc,
                    activate=activate,
                )
            except Exception as fallback_error:
                logger.critical(
                    "[DB-RECOVERY:%s] empty DB fallback also failed: %s",
                    short_id,
                    fallback_error,
                    exc_info=True,
                )
                exc = SQLiteRecoveryError(
                    "logical recovery failed and empty fallback failed: "
                    f"recovery={exc}; fallback={fallback_error}"
                )

        manifest.update(
            {
                "status": "recovery_failed",
                "recovery_completed_at_utc": _utc_iso(),
                "error_message": str(exc),
            }
        )
        try:
            _write_manifest(manifest_path, manifest)
        except Exception as manifest_error:
            logger.critical(
                "[DB-RECOVERY:%s] could not persist failure manifest %s: %s",
                short_id,
                manifest_path,
                manifest_error,
            )
        logger.critical(
            "[DB-RECOVERY:%s] recovery failed; archive retained at %s; error=%s",
            short_id,
            recovery_dir,
            exc,
        )
        if isinstance(exc, SQLiteRecoveryError):
            raise
        raise SQLiteRecoveryError(str(exc)) from exc
