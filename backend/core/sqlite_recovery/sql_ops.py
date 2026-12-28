"""SQLite CLI dump/recover export, transaction repair, and SQL import helpers."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Tuple

_ROLLBACK_LINE = re.compile(
    rb"(?m)^(?P<indent>[ \t]*)ROLLBACK;(?P<tail>[^\r\n]*)(?P<cr>\r?)$"
)
_RESERVED_SEQUENCE_TABLE_STMT = re.compile(
    rb"(?im)^(?P<indent>[ \t]*)CREATE[ \t]+TABLE[ \t]+"
    rb"(?:IF[ \t]+NOT[ \t]+EXISTS[ \t]+)?"
    rb"(?:(?:\"main\"|`main`|\[main\]|main)\.)?"
    rb"(?:\"sqlite_sequence\"|`sqlite_sequence`|\[sqlite_sequence\]|sqlite_sequence)"
    rb"[ \t]*\([^;]*?\)[ \t]*;(?:[ \t]*(?:--[^\r\n]*)?)(?P<cr>\r?)$"
)


def _comment_out_sql_block(match: re.Match[bytes]) -> bytes:
    """Comment out each line of a matched SQL statement, preserving line endings and count."""
    commented_lines = []
    for line in match.group(0).splitlines(keepends=True):
        if line.endswith(b"\r\n"):
            body, ending = line[:-2], b"\r\n"
        elif line.endswith(b"\n"):
            body, ending = line[:-1], b"\n"
        elif line.endswith(b"\r"):
            body, ending = line[:-1], b"\r"
        else:
            body, ending = line, b""
        commented_lines.append(
            b"-- [sqlite-recovery] skipped reserved internal table: "
            + body.lstrip(b" \t")
            + ending
        )
    return b"".join(commented_lines)


def normalize_dump_transaction(raw_sql: bytes) -> Tuple[bytes, int]:
    """Replace standalone dump ROLLBACK terminators with COMMIT, preserving CRLF."""
    return _ROLLBACK_LINE.subn(
        lambda match: (
            match.group("indent")
            + b"COMMIT;"
            + match.group("tail")
            + match.group("cr")
        ),
        raw_sql,
    )


def sanitize_recover_sql(raw_sql: bytes) -> Tuple[bytes, int]:
    """Comment out reserved CREATE TABLE sqlite_sequence DDL emitted by .recover.

    SQLite rejects ``CREATE TABLE sqlite_sequence(...)`` on import with
    ``object name reserved for internal use: sqlite_sequence`` even under
    ``PRAGMA writable_schema = on``. Keeping subsequent ``DELETE`` / ``INSERT``
    statements preserves AUTOINCREMENT counters once normal tables are created.
    """
    return _RESERVED_SEQUENCE_TABLE_STMT.subn(_comment_out_sql_block, raw_sql)


def _run_export(
    sqlite_cli: str,
    source: Path,
    command: str,
    sql_path: Path,
    stderr_path: Path,
) -> int:
    with sql_path.open("wb") as stdout_stream, stderr_path.open("wb") as stderr_stream:
        # The source passed here is always a container-local working copy or a
        # verified local candidate. Read-write opening is intentional so SQLite
        # may replay a copied hot journal/WAL without ever touching the mounted
        # production file.
        process = subprocess.run(
            [sqlite_cli, str(source), command],
            stdout=stdout_stream,
            stderr=stderr_stream,
            check=False,
            timeout=120,
        )
    return process.returncode


def _import_sql(
    sqlite_cli: str,
    sql_path: Path,
    candidate_path: Path,
    stdout_path: Path,
    stderr_path: Path,
) -> int:
    for suffix in ("", "-wal", "-shm", "-journal"):
        target = Path(str(candidate_path) + suffix)
        if target.exists():
            target.unlink()

    with sql_path.open("rb") as stdin_stream:
        with stdout_path.open("wb") as stdout_stream:
            with stderr_path.open("wb") as stderr_stream:
                process = subprocess.run(
                    [sqlite_cli, str(candidate_path)],
                    stdin=stdin_stream,
                    stdout=stdout_stream,
                    stderr=stderr_stream,
                    check=False,
                    timeout=180,
                )
    return process.returncode
