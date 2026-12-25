"""Shared exceptions, dataclasses, and small stateless helpers for SQLite recovery."""

from __future__ import annotations

import hashlib
import logging
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional

# 北京时间（UTC+8）
_BEIJING_TZ = timezone(timedelta(hours=8))

logger = logging.getLogger("core.sqlite_recovery")


class SQLiteRecoveryError(RuntimeError):
    """Raised when a damaged database cannot be rebuilt safely."""


@dataclass
class SQLiteValidationResult:
    valid: bool
    quick_check: List[str] = field(default_factory=list)
    integrity_check: List[str] = field(default_factory=list)
    foreign_key_violations: List[List[object]] = field(default_factory=list)
    tables: List[str] = field(default_factory=list)
    columns: Dict[str, List[str]] = field(default_factory=dict)
    row_counts: Dict[str, int] = field(default_factory=dict)
    error: Optional[str] = None

    @property
    def total_rows(self) -> int:
        return sum(self.row_counts.values())


@dataclass
class SQLiteRecoveryResult:
    success: bool
    event_id: str
    method: str
    source_path: Path
    recovery_dir: Path
    snapshot_path: Path
    active_path: Path
    binary_backup_path: Path
    sql_backup_path: Path
    validation: SQLiteValidationResult
    rollback_replacements: int
    manifest_path: Path


EmptyFallbackInitializer = Callable[[sqlite3.Connection], None]


def _utc_stamp(value: Optional[datetime] = None) -> str:
    return (value or datetime.now(_BEIJING_TZ)).astimezone(_BEIJING_TZ).strftime(
        "%Y%m%dT%H%M%S%f"
    )


def _utc_iso(value: Optional[datetime] = None) -> str:
    return (value or datetime.now(_BEIJING_TZ)).astimezone(_BEIJING_TZ).isoformat()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _quote_identifier(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")
