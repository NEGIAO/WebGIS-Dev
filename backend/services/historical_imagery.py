"""ESRI Wayback historical-imagery metadata sync and persistence."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from apscheduler.schedulers.background import BackgroundScheduler

from api.auth.db import auth_db_generation, get_auth_db_connection
from scripts.fetch_wayback_layers import (
    SOURCE_URL,
    TILE_SCHEME,
    WMTS_CAPABILITIES_URL,
    build_xyz_url,
    parse_entries,
)

logger = logging.getLogger(__name__)
PROVIDER_ID = "esri-wayback"
PROVIDER_NAME = "ESRI Wayback World Imagery"
_BEIJING_TZ = timezone(timedelta(hours=8))
_scheduler: Any = None


def _now_iso() -> str:
    return datetime.now(_BEIJING_TZ).isoformat()


def init_historical_imagery_storage() -> None:
    """Create the metadata and sync-state tables."""
    with get_auth_db_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS historical_imagery_layers (
                provider TEXT NOT NULL, layer_id TEXT NOT NULL,
                snapshot_date TEXT NOT NULL, code TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL, xyz_url TEXT NOT NULL,
                source_url TEXT NOT NULL, fetched_at TEXT NOT NULL,
                PRIMARY KEY (provider, layer_id)
            )
        """)
        conn.execute("""
            CREATE INDEX IF NOT EXISTS idx_historical_imagery_provider_date
            ON historical_imagery_layers(provider, snapshot_date DESC)
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS historical_imagery_sync_state (
                provider TEXT PRIMARY KEY, last_attempt_at TEXT,
                last_success_at TEXT, status TEXT NOT NULL DEFAULT 'never',
                error TEXT NOT NULL DEFAULT '', layer_count INTEGER NOT NULL DEFAULT 0
            )
        """)
        conn.commit()


def _normalize_entries(selection: Iterable[dict[str, Any]]) -> list[dict[str, str]]:
    normalized: list[dict[str, str]] = []
    seen_layer_ids: set[str] = set()
    for entry in parse_entries(list(selection)):
        layer_id = str(entry.get("layer_id") or "").strip()
        snapshot_date = str(entry.get("date") or "").strip()
        if not layer_id or not snapshot_date or layer_id in seen_layer_ids:
            continue
        try:
            datetime.strptime(snapshot_date, "%Y-%m-%d")
        except ValueError:
            continue
        seen_layer_ids.add(layer_id)
        normalized.append({
            "layer_id": layer_id,
            "date": snapshot_date,
            "code": str(entry.get("code") or "").strip(),
            "name": str(entry.get("name") or f"ESRI Wayback {snapshot_date}").strip(),
            "xyz_url": build_xyz_url(layer_id),
        })
    if not normalized:
        raise ValueError("ESRI Wayback response contains no valid snapshots")
    return normalized


def fetch_wayback_entries() -> list[dict[str, str]]:
    """Fetch and format snapshots from ESRI metadata."""
    with httpx.Client(timeout=30.0, follow_redirects=True, headers={
        "User-Agent": "WebGIS-Dev/Wayback-Metadata-Sync",
    }) as client:
        response = client.get(SOURCE_URL)
        response.raise_for_status()
        payload = response.json()
    selection = payload.get("Selection") if isinstance(payload, dict) else None
    if not isinstance(selection, list):
        raise ValueError("ESRI Wayback response is missing the Selection array")
    return _normalize_entries(selection)


def sync_wayback_layers() -> dict[str, Any]:
    """Fetch metadata and atomically replace the cached provider catalog."""
    _ensure_storage_once()
    attempted_at = _now_iso()
    try:
        entries = fetch_wayback_entries()
        fetched_at = _now_iso()
        with get_auth_db_connection() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM historical_imagery_layers WHERE provider = ?", (PROVIDER_ID,))
            conn.executemany(
                """
                INSERT INTO historical_imagery_layers
                    (provider, layer_id, snapshot_date, code, name, xyz_url, source_url, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (PROVIDER_ID, e["layer_id"], e["date"], e["code"], e["name"],
                     e["xyz_url"], SOURCE_URL, fetched_at)
                    for e in entries
                ],
            )
            conn.execute(
                """
                INSERT INTO historical_imagery_sync_state
                    (provider, last_attempt_at, last_success_at, status, error, layer_count)
                VALUES (?, ?, ?, 'success', '', ?)
                ON CONFLICT(provider) DO UPDATE SET
                    last_attempt_at = excluded.last_attempt_at,
                    last_success_at = excluded.last_success_at,
                    status = excluded.status,
                    error = excluded.error,
                    layer_count = excluded.layer_count
                """,
                (PROVIDER_ID, attempted_at, fetched_at, len(entries)),
            )
            conn.commit()
        _invalidate_catalog_cache()
        logger.info("ESRI Wayback metadata synced: %d snapshots", len(entries))
        return {"provider": PROVIDER_ID, "count": len(entries), "synced_at": fetched_at}
    except Exception as exc:
        error_text = str(exc)[:1000]
        try:
            with get_auth_db_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO historical_imagery_sync_state
                        (provider, last_attempt_at, status, error, layer_count)
                    VALUES (?, ?, 'failed', ?, 0)
                    ON CONFLICT(provider) DO UPDATE SET
                        last_attempt_at = excluded.last_attempt_at,
                        status = excluded.status,
                        error = excluded.error
                    """,
                    (PROVIDER_ID, attempted_at, error_text),
                )
                conn.commit()
        except Exception:
            logger.warning("Failed to persist Wayback sync failure state", exc_info=True)
        logger.error("ESRI Wayback metadata sync failed: %s", error_text, exc_info=True)
        raise


import threading

_storage_ready_gen = -1
_storage_lock = threading.Lock()
_catalog_cache_lock = threading.Lock()
_catalog_cache_gen = -1
_catalog_cache_value: dict[str, Any] | None = None


def _invalidate_catalog_cache() -> None:
    global _catalog_cache_value, _catalog_cache_gen
    with _catalog_cache_lock:
        _catalog_cache_value = None
        _catalog_cache_gen = -1


def _ensure_storage_once() -> None:
    """按 auth DB 代际守卫建表（线程安全）；DB 恢复/重建后代际变化会自动重跑 DDL。

    读路径不再每次请求都拿 SQLite 写锁（避免与同步任务竞争）。
    """
    global _storage_ready_gen
    generation = auth_db_generation()
    if _storage_ready_gen == generation:
        return
    with _storage_lock:
        generation = auth_db_generation()
        if _storage_ready_gen == generation:
            return
        init_historical_imagery_storage()
        _storage_ready_gen = generation


def build_wayback_catalog(rows: Iterable[Any], state: Any = None) -> dict[str, Any]:
    """Build the public catalog payload from cached rows and sync state.

    The response is a lightweight metadata adapter over ESRI's proprietary
    ``MapServer?f=json`` Selection list; it never proxies tiles or implements
    WMTS. External GIS clients should use ``wmts_capabilities_url`` directly.
    """
    layers = []
    for row in rows:
        tile_url = row["xyz_url"]
        layers.append({
            "id": f"esri-wayback-{row['layer_id']}",
            "provider": PROVIDER_ID,
            "date": row["snapshot_date"],
            "year": int(row["snapshot_date"][:4]),
            "layer_id": row["layer_id"],
            "code": row["code"],
            "name": row["name"],
            # 规范字段：tile_url_template 使用 {z}/{y}/{x}（TileMatrix/TileRow/TileCol）顺序；
            # tile_scheme 显式标记，避免被外部当作标准 XYZ {z}/{x}/{y} 误用。
            "tile_url_template": tile_url,
            "tile_scheme": TILE_SCHEME,
            # 兼容旧前端/旧消费方；与 tile_url_template 同值，后续可逐步弃用。
            "xyz_url": tile_url,
        })
    return {
        "provider": {"id": PROVIDER_ID, "name": PROVIDER_NAME},
        # 对外共享/ArcGIS Pro/QGIS 直接加载官方 WMTS，不再由本后端封装 WMTS。
        "wmts_capabilities_url": WMTS_CAPABILITIES_URL,
        "total": len(layers),
        "updated_at": state["last_success_at"] if state else None,
        "sync": {
            "status": state["status"] if state else "never",
            "last_attempt_at": state["last_attempt_at"] if state else None,
            "last_success_at": state["last_success_at"] if state else None,
            # 公开接口不暴露上游/SQLite 的内部错误细节。
            "error": "同步失败，请稍后重试" if state and state["status"] == "failed" else "",
        },
        "layers": layers,
    }


def get_wayback_catalog() -> dict[str, Any]:
    """Read the cached catalog (memory-cached per auth DB generation) without contacting ESRI."""
    global _catalog_cache_gen, _catalog_cache_value
    _ensure_storage_once()
    generation = auth_db_generation()
    with _catalog_cache_lock:
        if _catalog_cache_value is not None and _catalog_cache_gen == generation:
            return _catalog_cache_value
    with get_auth_db_connection() as conn:
        rows = conn.execute(
            """
            SELECT layer_id, snapshot_date, code, name, xyz_url
            FROM historical_imagery_layers
            WHERE provider = ? ORDER BY snapshot_date DESC, layer_id DESC
            """,
            (PROVIDER_ID,),
        ).fetchall()
        state = conn.execute(
            """
            SELECT last_attempt_at, last_success_at, status, error
            FROM historical_imagery_sync_state WHERE provider = ?
            """,
            (PROVIDER_ID,),
        ).fetchone()
    catalog = build_wayback_catalog(rows, state)
    with _catalog_cache_lock:
        _catalog_cache_gen = generation
        _catalog_cache_value = catalog
    return catalog


def start_historical_imagery_scheduler() -> Any:
    """Sync daily at 03:15 Beijing time and once immediately after startup."""
    global _scheduler
    from apscheduler.schedulers.background import BackgroundScheduler
    if _scheduler and _scheduler.running:
        return _scheduler
    scheduler = BackgroundScheduler(timezone=_BEIJING_TZ)
    scheduler.add_job(
        sync_wayback_layers, "cron", hour=3, minute=15,
        id="historical_imagery_wayback_daily", replace_existing=True,
        max_instances=1, coalesce=True,
    )
    scheduler.add_job(
        sync_wayback_layers, "date", run_date=datetime.now(_BEIJING_TZ),
        id="historical_imagery_wayback_startup", replace_existing=True,
    )
    scheduler.start()
    _scheduler = scheduler
    logger.info("Historical imagery scheduler started (03:15 Asia/Shanghai daily)")
    return scheduler


def shutdown_historical_imagery_scheduler(
    scheduler: Any = None,
) -> None:
    global _scheduler
    target = scheduler or _scheduler
    if target is None:
        return
    target.shutdown(wait=False)
    if target is _scheduler:
        _scheduler = None
    logger.info("Historical imagery scheduler stopped")
