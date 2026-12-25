"""Backup bundle fingerprinting, verified copying, guide, and manifest persistence."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

from core.sqlite_maintenance import record_maintenance_manifest

from .models import SQLiteRecoveryError, _sha256


def _file_fingerprint(path: Path) -> Dict[str, object]:
    before = path.stat()
    digest = _sha256(path)
    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise SQLiteRecoveryError(f"file changed while fingerprinting: {path}")
    return {
        "size": after.st_size,
        "sha256": digest,
        "last_modified_at_utc": datetime.fromtimestamp(
            after.st_mtime, tz=timezone.utc
        ).isoformat(),
    }


def _bundle_fingerprints(db_path: Path) -> Dict[str, Dict[str, object]]:
    fingerprints: Dict[str, Dict[str, object]] = {}
    for suffix in ("", "-wal", "-shm", "-journal"):
        path = Path(str(db_path) + suffix)
        if path.exists():
            fingerprints[suffix or "main"] = _file_fingerprint(path)
    return fingerprints


def _copy_file_verified(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(str(source), str(target))
    if source.stat().st_size != target.stat().st_size or _sha256(source) != _sha256(target):
        raise SQLiteRecoveryError(f"copy verification failed: {source} -> {target}")


def _copy_source_bundle(db_path: Path, snapshot_path: Path) -> List[Path]:
    """Create a timestamped, verified corrupt bundle without editing the source."""
    copied: List[Path] = []
    snapshot_path.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm", "-journal"):
        source = Path(str(db_path) + suffix)
        if not source.exists():
            continue
        target = Path(str(snapshot_path) + suffix)
        _copy_file_verified(source, target)
        copied.append(target)
    if snapshot_path not in copied:
        raise SQLiteRecoveryError(f"source database could not be backed up: {db_path}")
    return copied


def _copy_bundle_to_local(snapshot_path: Path, local_path: Path) -> None:
    for suffix in ("", "-wal", "-shm", "-journal"):
        source = Path(str(snapshot_path) + suffix)
        if source.exists():
            _copy_file_verified(source, Path(str(local_path) + suffix))


def _persist_attempt_artifacts(local_dir: Path, recovery_dir: Path, method: str) -> None:
    for source in local_dir.glob(f"{method}*"):
        if source.is_file():
            _copy_file_verified(source, recovery_dir / source.name)


def _write_manual_recovery_guide(
    path: Path,
    snapshot_path: Path,
    detected_at_utc: str,
    source_modified_at_utc: str,
    snapshot_sha256: str,
) -> None:
    path.write_text(
        "\n".join(
            [
                "SQLite corruption recovery archive",
                "==================================",
                f"Corruption detected at (UTC): {detected_at_utc}",
                f"Source last modified at (UTC): {source_modified_at_utc}",
                f"Timestamped corrupt backup: {snapshot_path}",
                f"Corrupt backup SHA256: {snapshot_sha256}",
                "",
                "Do not edit the timestamped corrupt backup in place.",
                "Copy it before any manual repair attempt.",
                "",
                "Manual logical rebuild example:",
                f'  sqlite3 "{snapshot_path}" .dump > manual_dump.sql',
                "  replace the terminal ROLLBACK; line with COMMIT;",
                "  sqlite3 manual_recovered.db < manual_dump.sql",
                '  sqlite3 manual_recovered.db "PRAGMA quick_check; PRAGMA integrity_check;"',
                "",
            ]
        ),
        encoding="utf-8",
    )


def _record_manifest_in_candidate(candidate: Path, manifest: Dict[str, object]) -> None:
    conn = sqlite3.connect(str(candidate), timeout=15)
    try:
        record_maintenance_manifest(conn, manifest)
        conn.commit()
    finally:
        conn.close()


def _write_manifest(path: Path, payload: Dict[str, object]) -> None:
    """Atomically persist a recovery manifest on the mounted volume."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.parent / f".{path.name}.{uuid.uuid4().hex}.tmp"
    try:
        with temporary.open("w", encoding="utf-8", newline="\n") as stream:
            json.dump(payload, stream, ensure_ascii=False, indent=2, default=str)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(str(temporary), str(path))
    finally:
        if temporary.exists():
            temporary.unlink()
