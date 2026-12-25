"""Read-only SQLite integrity validation and CLI discovery helpers."""

from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set

from .models import SQLiteRecoveryError, SQLiteValidationResult, _quote_identifier


def _find_sqlite_cli(explicit: Optional[str] = None) -> str:
    if explicit:
        resolved = shutil.which(explicit) or explicit
        if Path(resolved).exists() or shutil.which(resolved):
            return str(resolved)
        raise SQLiteRecoveryError(f"sqlite3 CLI 不存在: {explicit}")

    resolved = shutil.which("sqlite3")
    if not resolved:
        raise SQLiteRecoveryError(
            "未找到 sqlite3 CLI；自动逻辑恢复必须安装 sqlite3 命令行工具"
        )
    return resolved


def _read_only_uri(path: Path) -> str:
    return path.resolve().as_uri() + "?mode=ro"


def validate_sqlite_database(
    db_path: Path,
    required_tables: Optional[Iterable[str]] = None,
    required_columns: Optional[Dict[str, Iterable[str]]] = None,
    minimum_total_rows: int = 0,
    require_foreign_key_clean: bool = False,
) -> SQLiteValidationResult:
    """Validate physical integrity and collect table/row information read-only."""
    db_path = Path(db_path)
    required: Set[str] = set(required_tables or ())
    required_column_sets: Dict[str, Set[str]] = {
        table: set(columns) for table, columns in (required_columns or {}).items()
    }

    try:
        conn = sqlite3.connect(_read_only_uri(db_path), uri=True, timeout=10)
        try:
            quick_rows = [str(row[0]) for row in conn.execute("PRAGMA quick_check").fetchall()]
            integrity_rows = [str(row[0]) for row in conn.execute("PRAGMA integrity_check").fetchall()]
            foreign_rows = [list(row) for row in conn.execute("PRAGMA foreign_key_check").fetchall()]
            tables = [
                str(row[0])
                for row in conn.execute(
                    "SELECT name FROM sqlite_master "
                    "WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
                ).fetchall()
            ]
            columns_by_table: Dict[str, List[str]] = {}
            row_counts: Dict[str, int] = {}
            for table in tables:
                columns_by_table[table] = [
                    str(row[1])
                    for row in conn.execute(
                        f"PRAGMA table_info({_quote_identifier(table)})"
                    ).fetchall()
                ]
                row_counts[table] = int(
                    conn.execute(
                        f"SELECT COUNT(*) FROM {_quote_identifier(table)}"
                    ).fetchone()[0]
                )
        finally:
            conn.close()
    except Exception as exc:
        return SQLiteValidationResult(valid=False, error=str(exc))

    quick_ok = quick_rows == ["ok"]
    integrity_ok = integrity_rows == ["ok"]
    required_ok = required.issubset(set(tables))
    missing_columns = {
        table: sorted(expected - set(columns_by_table.get(table, [])))
        for table, expected in required_column_sets.items()
        if expected - set(columns_by_table.get(table, []))
    }
    columns_ok = not missing_columns
    row_count_ok = sum(row_counts.values()) >= minimum_total_rows
    foreign_ok = not require_foreign_key_clean or not foreign_rows

    error_parts: List[str] = []
    if not quick_ok:
        error_parts.append("quick_check 未返回 ok")
    if not integrity_ok:
        error_parts.append("integrity_check 未返回 ok")
    if not required_ok:
        error_parts.append(f"缺少必要表: {sorted(required - set(tables))}")
    if not columns_ok:
        error_parts.append(f"missing required columns: {missing_columns}")
    if not row_count_ok:
        error_parts.append(
            f"恢复总行数 {sum(row_counts.values())} 低于最低要求 {minimum_total_rows}"
        )
    if not foreign_ok:
        error_parts.append(f"存在 {len(foreign_rows)} 条外键异常")

    return SQLiteValidationResult(
        valid=(
            quick_ok
            and integrity_ok
            and required_ok
            and columns_ok
            and row_count_ok
            and foreign_ok
        ),
        quick_check=quick_rows,
        integrity_check=integrity_rows,
        foreign_key_violations=foreign_rows,
        tables=tables,
        columns=columns_by_table,
        row_counts=row_counts,
        error="; ".join(error_parts) or None,
    )


def is_sqlite_database_corrupted(db_path: Path) -> bool:
    """Return True for SQLite corruption; propagate unrelated filesystem errors.

    V3.7.11: 使用完整 integrity_check 而非 quick_check(1)。quick_check 不校验
    索引与表的一致性，索引级损坏时返回 ok，导致恢复分支永远不触发；而启动后的
    validate_sqlite_database() 完整校验失败，应用进入永久降级并逐请求重试。
    integrity_check(N) 的 N 只限制返回的错误条数，仍会扫描整个库，因此用 1
    即可在发现首个问题时立即返回，避免损坏库输出大量错误行。
    """
    db_path = Path(db_path)
    if not db_path.exists():
        return False

    try:
        conn = sqlite3.connect(_read_only_uri(db_path), uri=True, timeout=5)
        try:
            rows = conn.execute("PRAGMA integrity_check(1)").fetchall()
            return not rows or any(str(row[0]).lower() != "ok" for row in rows)
        finally:
            conn.close()
    except sqlite3.DatabaseError:
        return True
