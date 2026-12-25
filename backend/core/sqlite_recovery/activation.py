"""Candidate staging activation, source rollback, and fallback restoration helpers."""

from __future__ import annotations

import os
import sqlite3
import sys
import tempfile
from dataclasses import asdict
from pathlib import Path
from typing import Dict, Optional, Sequence

from .bundle_io import (
    _bundle_fingerprints,
    _copy_file_verified,
    _record_manifest_in_candidate,
    _write_manifest,
)
from .models import (
    EmptyFallbackInitializer,
    SQLiteRecoveryError,
    SQLiteRecoveryResult,
    SQLiteValidationResult,
    _read_text,
    _sha256,
    _utc_iso,
    logger,
)


def _pkg():
    return sys.modules["core.sqlite_recovery"]


def _restore_source_bundle(
    snapshot_path: Path,
    db_path: Path,
    recovery_dir: Path,
    event_id: str,
) -> None:
    """Restore the original corrupt bundle if activation fails after replacement."""
    staged_paths: Dict[str, Path] = {}
    suffixes = ("", "-wal", "-shm", "-journal")
    try:
        for suffix in suffixes:
            archived = Path(str(snapshot_path) + suffix)
            if not archived.exists():
                continue
            staged = db_path.parent / (
                f".{db_path.name}.rollback.{event_id}{suffix or '.main'}.tmp"
            )
            _copy_file_verified(archived, staged)
            staged_paths[suffix] = staged

        if "" not in staged_paths:
            raise SQLiteRecoveryError("original main database backup is unavailable")

        # Remove sidecars belonging to the failed candidate before restoring the
        # archived bundle. The main database is replaced last so no restored WAL
        # can ever be opened against the candidate main file.
        for suffix in suffixes[1:]:
            active_sidecar = Path(str(db_path) + suffix)
            if active_sidecar.exists():
                failed_sidecar = recovery_dir / f"failed_candidate{suffix}"
                os.replace(str(active_sidecar), str(failed_sidecar))

        for suffix in suffixes[1:]:
            staged = staged_paths.get(suffix)
            if staged is not None:
                os.replace(str(staged), str(Path(str(db_path) + suffix)))

        os.replace(str(staged_paths[""]), str(db_path))
        logger.critical(
            "[DB-RECOVERY:%s] activation rolled back to the archived source bundle",
            event_id[:8],
        )
    finally:
        for staged in staged_paths.values():
            if staged.exists():
                try:
                    staged.unlink()
                except OSError:
                    logger.warning("Could not remove rollback staging file: %s", staged)


def _activate_candidate(
    db_path: Path,
    candidate_path: Path,
    snapshot_path: Path,
    recovery_dir: Path,
    event_id: str,
    source_bundle: Dict[str, Dict[str, object]],
    required_tables: Optional[Sequence[str]],
    required_columns: Optional[Dict[str, Sequence[str]]],
    minimum_total_rows: int,
    require_foreign_key_clean: bool,
) -> SQLiteValidationResult:
    """Validate a mounted staging copy, then atomically replace the live main file."""
    pkg = _pkg()
    short_id = event_id[:8]
    staging = db_path.parent / f".{db_path.name}.recovered.{event_id}.tmp"
    moved_sidecars: Dict[Path, Path] = {}
    main_replaced = False
    try:
        _copy_file_verified(candidate_path, staging)
        staging_validation = pkg.validate_sqlite_database(
            staging,
            required_tables=required_tables,
            required_columns=required_columns,
            minimum_total_rows=minimum_total_rows,
            require_foreign_key_clean=require_foreign_key_clean,
        )
        if not staging_validation.valid:
            raise SQLiteRecoveryError(
                f"mounted staging validation failed: {staging_validation.error}"
            )
        logger.info(
            "[DB-RECOVERY:%s] mounted staging database verified: %s",
            short_id,
            staging,
        )

        # Recovery work may overlap with read/write activity that updates SQLite
        # WAL/SHM sidecars or another connection. Only replacement of the live
        # main file must cancel activation; moving sidecars below is intentional.
        live_bundle = _bundle_fingerprints(db_path)
        live_main = live_bundle.get("main")
        source_main = source_bundle.get("main")
        if (
            live_main is None
            or source_main is None
            or live_main["sha256"] != source_main["sha256"]
        ):
            raise SQLiteRecoveryError(
                "live database changed during recovery; activation cancelled"
            )

        # Stale WAL/journal sidecars must not be left beside the rebuilt main DB.
        # Move them into the timestamped archive, and restore them if replacement
        # itself fails before the new main database becomes active.
        for suffix in ("-wal", "-shm", "-journal"):
            sidecar = Path(str(db_path) + suffix)
            if not sidecar.exists():
                continue
            archived = recovery_dir / f"live_at_activation{suffix}"
            os.replace(str(sidecar), str(archived))
            moved_sidecars[sidecar] = archived

        os.replace(str(staging), str(db_path))
        main_replaced = True

        active_validation = pkg.validate_sqlite_database(
            db_path,
            required_tables=required_tables,
            required_columns=required_columns,
            minimum_total_rows=minimum_total_rows,
            require_foreign_key_clean=require_foreign_key_clean,
        )
        if not active_validation.valid:
            raise SQLiteRecoveryError(
                f"active database validation failed: {active_validation.error}"
            )
        return active_validation
    except Exception as activation_error:
        if main_replaced:
            try:
                _restore_source_bundle(
                    snapshot_path,
                    db_path,
                    recovery_dir,
                    event_id,
                )
            except Exception as rollback_error:
                raise SQLiteRecoveryError(
                    "candidate activation failed and automatic source rollback also "
                    f"failed: activation={activation_error}; rollback={rollback_error}"
                ) from activation_error
        else:
            for original, archived in reversed(list(moved_sidecars.items())):
                if archived.exists():
                    try:
                        os.replace(str(archived), str(original))
                    except OSError as rollback_error:
                        logger.critical(
                            "[DB-RECOVERY:%s] could not restore sidecar %s: %s",
                            short_id,
                            original,
                            rollback_error,
                        )
        if isinstance(activation_error, SQLiteRecoveryError):
            raise
        raise SQLiteRecoveryError(str(activation_error)) from activation_error
    finally:
        if staging.exists():
            try:
                staging.unlink()
            except OSError:
                logger.warning("Could not remove recovery staging file: %s", staging)


def _create_and_activate_empty_fallback(
    db_path: Path,
    *,
    cli: Optional[str],
    stamp: str,
    event_id: str,
    recovery_dir: Path,
    snapshot_path: Path,
    manifest_path: Path,
    manifest: Dict[str, object],
    source_bundle: Dict[str, Dict[str, object]],
    required_tables: Optional[Sequence[str]],
    required_columns: Optional[Dict[str, Sequence[str]]],
    require_foreign_key_clean: bool,
    initializer: EmptyFallbackInitializer,
    recovery_error: Exception,
    activate: bool,
) -> SQLiteRecoveryResult:
    """Build a verified empty schema after recovery failed, preserving the archive."""
    pkg = _pkg()
    short_id = event_id[:8]
    binary_backup = recovery_dir / f"{db_path.stem}.empty-fallback.{stamp}.backup.db"
    sql_backup = recovery_dir / f"{db_path.stem}.empty-fallback.{stamp}.backup.sql"

    with tempfile.TemporaryDirectory(prefix=f"sqlite-empty-fallback-{short_id}-") as temp_name:
        work_dir = Path(temp_name)
        candidate = work_dir / "candidate_empty_fallback.db"
        conn = sqlite3.connect(str(candidate), timeout=15)
        try:
            conn.execute("PRAGMA journal_mode=DELETE;")
            conn.execute("PRAGMA synchronous=FULL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            initializer(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

        validation = pkg.validate_sqlite_database(
            candidate,
            required_tables=required_tables,
            required_columns=required_columns,
            minimum_total_rows=0,
            require_foreign_key_clean=require_foreign_key_clean,
        )
        if not validation.valid:
            raise SQLiteRecoveryError(
                f"empty fallback candidate validation failed: {validation.error}"
            )

        manifest.update(
            {
                "status": "empty_fallback_candidate_verified",
                "recovery_method": "empty_fallback",
                "degraded_mode": True,
                "fallback_reason": str(recovery_error),
                "error_message": str(recovery_error),
                "validation": asdict(validation),
                "rollback_replacements": 0,
            }
        )
        _record_manifest_in_candidate(candidate, manifest)
        validation = pkg.validate_sqlite_database(
            candidate,
            required_tables=required_tables,
            required_columns=required_columns,
            minimum_total_rows=0,
            require_foreign_key_clean=require_foreign_key_clean,
        )
        if not validation.valid:
            raise SQLiteRecoveryError(
                f"empty fallback failed after audit record: {validation.error}"
            )

        _copy_file_verified(candidate, binary_backup)
        backup_validation = pkg.validate_sqlite_database(
            binary_backup,
            required_tables=required_tables,
            required_columns=required_columns,
            minimum_total_rows=0,
            require_foreign_key_clean=require_foreign_key_clean,
        )
        if not backup_validation.valid:
            raise SQLiteRecoveryError(
                f"empty fallback backup failed validation: {backup_validation.error}"
            )

        local_sql_backup = work_dir / "empty_fallback.backup.sql"
        sql_stderr = work_dir / "empty_fallback_export.stderr.txt"
        if cli:
            sql_rc = pkg._run_export(cli, candidate, ".dump", local_sql_backup, sql_stderr)
            if (
                sql_rc != 0
                or not local_sql_backup.is_file()
                or not local_sql_backup.stat().st_size
            ):
                raise SQLiteRecoveryError(
                    f"empty fallback SQL export failed: {_read_text(sql_stderr)[:500]}"
                )
            _copy_file_verified(
                sql_stderr,
                recovery_dir / "empty_fallback_export.stderr.txt",
            )
        else:
            dump_conn = sqlite3.connect(str(candidate), timeout=15)
            try:
                dump_text = "\n".join(dump_conn.iterdump()) + "\n"
            finally:
                dump_conn.close()
            local_sql_backup.write_text(dump_text, encoding="utf-8", newline="\n")
        _copy_file_verified(local_sql_backup, sql_backup)

        active_path = binary_backup
        active_validation = validation
        if activate:
            active_validation = _activate_candidate(
                db_path,
                candidate,
                snapshot_path,
                recovery_dir,
                event_id,
                source_bundle,
                required_tables,
                required_columns,
                0,
                require_foreign_key_clean,
            )
            active_path = db_path

        completed_at = _utc_iso()
        manifest.update(
            {
                "status": "recovery_degraded_empty",
                "recovery_completed_at_utc": completed_at,
                "active_path": str(active_path),
                "activated": activate,
                "validation": asdict(active_validation),
                "binary_backup_path": str(binary_backup),
                "binary_backup_sha256": _sha256(binary_backup),
                "sql_backup_path": str(sql_backup),
                "sql_backup_sha256": _sha256(sql_backup),
                "maintenance_record_sync_required": True,
            }
        )
        if active_path.is_file():
            manifest["active_sha256"] = _sha256(active_path)
        _write_manifest(manifest_path, manifest)
        if activate:
            _record_manifest_in_candidate(db_path, manifest)

        logger.critical(
            "[DB-RECOVERY:%s] logical recovery failed; verified empty auth DB "
            "activated in degraded mode. Corrupt archive retained at %s; reason=%s",
            short_id,
            recovery_dir,
            recovery_error,
        )
        return SQLiteRecoveryResult(
            success=True,
            event_id=event_id,
            method="empty_fallback",
            source_path=db_path,
            recovery_dir=recovery_dir,
            snapshot_path=snapshot_path,
            active_path=active_path,
            binary_backup_path=binary_backup,
            sql_backup_path=sql_backup,
            validation=active_validation,
            rollback_replacements=0,
            manifest_path=manifest_path,
        )


def _restore_from_previous_verified_backup(
    db_path: Path,
    *,
    event_id: str,
    recovery_dir: Path,
    snapshot_path: Path,
    manifest_path: Path,
    manifest: Dict[str, object],
    source_bundle: Dict[str, Dict[str, object]],
    required_tables: Optional[Sequence[str]],
    required_columns: Optional[Dict[str, Sequence[str]]],
    minimum_total_rows: int,
    require_foreign_key_clean: bool,
) -> Optional[SQLiteRecoveryResult]:
    """激活最近一份历史验证备份，避免逻辑重建失败时把主库降级成空库。

    历史 recovery_backups/*/*.recovered.*.backup.db 都是此前通过
    integrity_check 与最小行数校验后落地的备份。当前损坏库无法重建时，
    优先恢复其中最新且再次校验通过的一份；只有完全没有可用备份时才允许
    调用方决定是否需要空库降级。
    """
    pkg = _pkg()
    backup_root = db_path.parent / "recovery_backups"
    if not backup_root.is_dir():
        return None

    candidates = sorted(
        (
            p
            for p in backup_root.rglob("*.recovered.*.backup.db")
            if p.is_file() and p.stat().st_size > 0
        ),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )[:10]
    if not candidates:
        logger.warning("[DB-RECOVERY:%s] no previous verified backup available", event_id[:8])
        return None

    # 空库备份不得作为恢复源：一个只有 schema 的库会让用户数据再次“消失”。
    min_rows = max(1, minimum_total_rows)
    for candidate in candidates:
        try:
            validation = pkg.validate_sqlite_database(
                candidate,
                required_tables=required_tables,
                required_columns=required_columns,
                minimum_total_rows=min_rows,
                require_foreign_key_clean=require_foreign_key_clean,
            )
            if not validation.valid:
                logger.warning(
                    "[DB-RECOVERY:%s] previous backup rejected: %s (%s)",
                    event_id[:8],
                    candidate,
                    validation.error,
                )
                continue

            logger.warning(
                "[DB-RECOVERY:%s] previous verified backup accepted: %s rows=%d",
                event_id[:8],
                candidate,
                validation.total_rows,
            )
            active_validation = _activate_candidate(
                db_path,
                candidate,
                snapshot_path,
                recovery_dir,
                event_id,
                source_bundle,
                required_tables,
                required_columns,
                min_rows,
                require_foreign_key_clean,
            )
            sql_backup = candidate.with_name(
                candidate.name.replace(".backup.db", ".backup.sql")
            )
            manifest.update(
                {
                    "status": "recovery_succeeded",
                    "recovery_method": "previous_verified_backup",
                    "source_backup_path": str(candidate),
                    "source_backup_sha256": _sha256(candidate),
                    "recovery_completed_at_utc": _utc_iso(),
                    "validation": asdict(active_validation),
                    "active_path": str(db_path),
                    "activated": True,
                    "maintenance_record_sync_required": True,
                }
            )
            attempts = manifest.get("attempts")
            if isinstance(attempts, list):
                attempts.append(
                    {
                        "method": "previous_verified_backup",
                        "status": "success",
                        "path": str(candidate),
                        "rows": validation.total_rows,
                    }
                )
            _write_manifest(manifest_path, manifest)
            return SQLiteRecoveryResult(
                success=True,
                event_id=event_id,
                method="previous_verified_backup",
                source_path=db_path,
                recovery_dir=recovery_dir,
                snapshot_path=snapshot_path,
                active_path=db_path,
                binary_backup_path=candidate,
                sql_backup_path=sql_backup if sql_backup.is_file() else candidate,
                validation=active_validation,
                rollback_replacements=0,
                manifest_path=manifest_path,
            )
        except Exception as exc:
            logger.warning(
                "[DB-RECOVERY:%s] previous backup activation failed: %s (%s)",
                event_id[:8],
                candidate,
                exc,
            )
    return None
