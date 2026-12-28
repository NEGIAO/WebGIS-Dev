"""Conservative SQLite backup, validation, and logical-rebuild recovery package.

The recovery path never edits or deletes the source database before a rebuilt
candidate has passed integrity validation and has been backed up.  It prefers
the same logical recovery sequence that has proven reliable manually:

    sqlite3 source.db .dump -> replace terminal ROLLBACK with COMMIT
    -> import into a new database -> validate -> activate

If the normal dump cannot produce a valid candidate, SQLite's ``.recover`` is
used as a best-effort fallback when supported by the installed CLI.
"""

from __future__ import annotations

import sqlite3

from .activation import (
    _activate_candidate,
    _create_and_activate_empty_fallback,
    _restore_from_previous_verified_backup,
    _restore_source_bundle,
)
from .bundle_io import (
    _bundle_fingerprints,
    _copy_bundle_to_local,
    _copy_file_verified,
    _copy_source_bundle,
    _file_fingerprint,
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
    _quote_identifier,
    _read_text,
    _sha256,
    _utc_iso,
    _utc_stamp,
    logger,
)
from .orchestrator import recover_sqlite_database
from .sql_ops import (
    _RESERVED_SEQUENCE_TABLE_STMT,
    _ROLLBACK_LINE,
    _import_sql,
    _run_export,
    normalize_dump_transaction,
    sanitize_recover_sql,
)
from .validation import (
    _find_sqlite_cli,
    _read_only_uri,
    is_sqlite_database_corrupted,
    validate_sqlite_database,
)

__all__ = [
    "sqlite3",
    "EmptyFallbackInitializer",
    "SQLiteRecoveryError",
    "SQLiteRecoveryResult",
    "SQLiteValidationResult",
    "is_sqlite_database_corrupted",
    "normalize_dump_transaction",
    "recover_sqlite_database",
    "sanitize_recover_sql",
    "validate_sqlite_database",
    "_BEIJING_TZ",
    "_RESERVED_SEQUENCE_TABLE_STMT",
    "_ROLLBACK_LINE",
    "_activate_candidate",
    "_bundle_fingerprints",
    "_copy_bundle_to_local",
    "_copy_file_verified",
    "_copy_source_bundle",
    "_create_and_activate_empty_fallback",
    "_file_fingerprint",
    "_find_sqlite_cli",
    "_import_sql",
    "_persist_attempt_artifacts",
    "_quote_identifier",
    "_read_only_uri",
    "_read_text",
    "_record_manifest_in_candidate",
    "_restore_from_previous_verified_backup",
    "_restore_source_bundle",
    "_run_export",
    "_sha256",
    "_utc_iso",
    "_utc_stamp",
    "_write_manifest",
    "_write_manual_recovery_guide",
    "logger",
]
