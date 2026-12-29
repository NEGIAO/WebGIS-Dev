"""ESRI Wayback historical-imagery metadata sync and persistence."""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from apscheduler.schedulers.background import BackgroundScheduler

from api.auth.db import auth_db_generation, get_auth_db_connection
from scripts.fetch_wayback_layers import (
    SOURCE_URL,
    TILE_SCHEME,
    WAYBACK_CONFIG_URL,
    WMTS_CAPABILITIES_URL,
    build_xyz_url,
    normalize_wayback_url,
    parse_entries,
    parse_wayback_config_entries,
)

logger = logging.getLogger(__name__)
PROVIDER_ID = "esri-wayback"
PROVIDER_NAME = "ESRI Wayback World Imagery"
_BEIJING_TZ = timezone(timedelta(hours=8))
_scheduler: Any = None


def _now_iso() -> str:
    return datetime.now(_BEIJING_TZ).isoformat()


def init_historical_imagery_storage() -> None:
    """Create the metadata and sync-state tables, applying idempotent column migrations."""
    with get_auth_db_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS historical_imagery_layers (
                provider TEXT NOT NULL, layer_id TEXT NOT NULL,
                snapshot_date TEXT NOT NULL, code TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL, xyz_url TEXT NOT NULL,
                metadata_layer_url TEXT NOT NULL DEFAULT '',
                source_url TEXT NOT NULL, fetched_at TEXT NOT NULL,
                PRIMARY KEY (provider, layer_id)
            )
        """)
        existing_cols = {
            row["name"] if isinstance(row, dict) or hasattr(row, "keys") else row[1]
            for row in conn.execute("PRAGMA table_info(historical_imagery_layers)").fetchall()
        }
        if "metadata_layer_url" not in existing_cols:
            conn.execute(
                "ALTER TABLE historical_imagery_layers "
                "ADD COLUMN metadata_layer_url TEXT NOT NULL DEFAULT ''"
            )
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


def _finalize_normalized_entries(raw_entries: Iterable[dict[str, Any]]) -> list[dict[str, str]]:
    normalized: list[dict[str, str]] = []
    seen_layer_ids: set[str] = set()
    for entry in raw_entries:
        layer_id = str(entry.get("layer_id") or "").strip()
        snapshot_date = str(entry.get("date") or "").strip()
        if not layer_id or not snapshot_date or layer_id in seen_layer_ids:
            continue
        try:
            datetime.strptime(snapshot_date, "%Y-%m-%d")
        except ValueError:
            continue
        seen_layer_ids.add(layer_id)
        metadata_layer_url = normalize_wayback_url(
            entry.get("metadata_layer_url") or ""
        ).rstrip("/")
        normalized.append({
            "layer_id": layer_id,
            "date": snapshot_date,
            "code": str(entry.get("code") or "").strip(),
            "name": str(entry.get("name") or f"ESRI Wayback {snapshot_date}").strip(),
            "xyz_url": build_xyz_url(layer_id),
            "metadata_layer_url": metadata_layer_url,
        })
    if not normalized:
        raise ValueError("ESRI Wayback response contains no valid snapshots")
    normalized.sort(
        key=lambda e: (e["date"], int(e["layer_id"]) if e["layer_id"].isdigit() else 0),
        reverse=True,
    )
    return normalized


def _normalize_entries(selection: Iterable[dict[str, Any]]) -> list[dict[str, str]]:
    return _finalize_normalized_entries(parse_entries(list(selection)))


def _normalize_wayback_config(config_map: dict[str, Any]) -> list[dict[str, str]]:
    return _finalize_normalized_entries(parse_wayback_config_entries(config_map))


def fetch_wayback_entries() -> tuple[list[dict[str, str]], str]:
    """Fetch snapshots from official waybackconfig.json (with metadataLayerUrl),
    falling back to legacy MapServer?f=json Selection when unavailable.

    Returns ``(entries, used_source_url)``.
    """
    headers = {"User-Agent": "WebGIS-Dev/Wayback-Metadata-Sync"}
    with httpx.Client(timeout=30.0, follow_redirects=True, headers=headers) as client:
        try:
            resp = client.get(WAYBACK_CONFIG_URL)
            resp.raise_for_status()
            payload = resp.json()
            if isinstance(payload, dict):
                return _normalize_wayback_config(payload), WAYBACK_CONFIG_URL
        except Exception as exc:
            logger.warning(
                "waybackconfig.json fetch failed, falling back to Selection endpoint: %s",
                exc,
            )

        response = client.get(SOURCE_URL)
        response.raise_for_status()
        payload = response.json()
    selection = payload.get("Selection") if isinstance(payload, dict) else None
    if not isinstance(selection, list):
        raise ValueError("ESRI Wayback response is missing the Selection array")
    return _normalize_entries(selection), SOURCE_URL


def sync_wayback_layers() -> dict[str, Any]:
    """Fetch metadata and atomically replace the cached provider catalog."""
    _ensure_storage_once()
    attempted_at = _now_iso()
    try:
        entries, used_source_url = fetch_wayback_entries()
        fetched_at = _now_iso()
        with get_auth_db_connection() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM historical_imagery_layers WHERE provider = ?", (PROVIDER_ID,))
            conn.executemany(
                """
                INSERT INTO historical_imagery_layers
                    (provider, layer_id, snapshot_date, code, name, xyz_url,
                     metadata_layer_url, source_url, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (PROVIDER_ID, e["layer_id"], e["date"], e["code"], e["name"],
                     e["xyz_url"], e.get("metadata_layer_url", ""), used_source_url, fetched_at)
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
        logger.info(
            "ESRI Wayback metadata synced: %d snapshots (source=%s)",
            len(entries),
            used_source_url,
        )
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


_storage_ready_gen = -1
_storage_lock = threading.Lock()
_catalog_cache_lock = threading.Lock()
_catalog_cache_gen = -1
_catalog_version = 0
_catalog_cache_value: dict[str, Any] | None = None
_release_cache_list: list[dict[str, Any]] | None = None
_release_cache_map: dict[int, dict[str, Any]] | None = None


def _invalidate_catalog_cache() -> None:
    global _catalog_cache_value, _catalog_cache_gen, _catalog_version, _release_cache_list, _release_cache_map
    with _catalog_cache_lock:
        _catalog_version += 1
        _catalog_cache_value = None
        _catalog_cache_gen = -1
        _release_cache_list = None
        _release_cache_map = None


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


def _row_get(row: Any, key: str, default: Any = "") -> Any:
    if isinstance(row, dict):
        return row.get(key, default)
    try:
        return row[key]
    except (KeyError, IndexError, TypeError):
        return default


def build_wayback_catalog(rows: Iterable[Any], state: Any = None) -> dict[str, Any]:
    """Build the public catalog payload from cached rows and sync state.

    The response is a lightweight metadata adapter over ESRI's public Wayback
    config / Selection list; it never proxies tiles or implements WMTS.
    External GIS clients should use ``wmts_capabilities_url`` directly.
    """
    layers = []
    for row in rows:
        tile_url = _row_get(row, "xyz_url", "")
        layer_id = _row_get(row, "layer_id", "")
        snapshot_date = _row_get(row, "snapshot_date", "")
        metadata_layer_url = str(_row_get(row, "metadata_layer_url", "") or "").strip()
        layers.append({
            "id": f"esri-wayback-{layer_id}",
            "provider": PROVIDER_ID,
            "date": snapshot_date,
            "year": int(snapshot_date[:4]),
            "layer_id": layer_id,
            "code": _row_get(row, "code", ""),
            "name": _row_get(row, "name", ""),
            # 规范字段：tile_url_template 使用 {z}/{y}/{x}（TileMatrix/TileRow/TileCol）顺序；
            # tile_scheme 显式标记，避免被外部当作标准 XYZ {z}/{x}/{y} 误用。
            "tile_url_template": tile_url,
            "tile_scheme": TILE_SCHEME,
            # 兼容旧前端/旧消费方；与 tile_url_template 同值，后续可逐步弃用。
            "xyz_url": tile_url,
            # 是否具备上游 metadataLayerUrl（供真实拍摄日期与传感器查询使用）。
            "has_metadata": bool(metadata_layer_url),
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


def _load_catalog_and_releases() -> tuple[dict[str, Any], list[dict[str, Any]], dict[int, dict[str, Any]]]:
    global _catalog_cache_gen, _catalog_cache_value, _release_cache_list, _release_cache_map
    _ensure_storage_once()
    generation = auth_db_generation()
    with _catalog_cache_lock:
        if (
            _catalog_cache_value is not None
            and _release_cache_list is not None
            and _release_cache_map is not None
            and _catalog_cache_gen == generation
        ):
            return _catalog_cache_value, _release_cache_list, _release_cache_map
        snapshot_version = _catalog_version
    with get_auth_db_connection() as conn:
        rows = conn.execute(
            """
            SELECT layer_id, snapshot_date, code, name, xyz_url, metadata_layer_url
            FROM historical_imagery_layers
            WHERE provider = ? ORDER BY snapshot_date DESC, CAST(layer_id AS INTEGER) DESC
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
    release_list: list[dict[str, Any]] = []
    release_map: dict[int, dict[str, Any]] = {}
    for row in rows:
        layer_id = str(_row_get(row, "layer_id", "") or "").strip()
        if not layer_id.isdigit():
            continue
        release_num = int(layer_id)
        item = {
            "release_num": release_num,
            "layer_id": layer_id,
            "date": str(_row_get(row, "snapshot_date", "") or "").strip(),
            "code": str(_row_get(row, "code", "") or "").strip(),
            "name": str(_row_get(row, "name", "") or "").strip(),
            "tile_url_template": str(_row_get(row, "xyz_url", "") or "").strip(),
            "metadata_layer_url": normalize_wayback_url(
                _row_get(row, "metadata_layer_url", "") or ""
            ).rstrip("/"),
        }
        release_list.append(item)
        release_map[release_num] = item
    with _catalog_cache_lock:
        if auth_db_generation() == generation and _catalog_version == snapshot_version:
            _catalog_cache_gen = generation
            _catalog_cache_value = catalog
            _release_cache_list = release_list
            _release_cache_map = release_map
    return catalog, release_list, release_map


def get_wayback_catalog() -> dict[str, Any]:
    """Read the cached catalog (memory-cached per auth DB generation) without contacting ESRI."""
    catalog, _, _ = _load_catalog_and_releases()
    return catalog


def get_wayback_release_list() -> list[dict[str, Any]]:
    """Return descending-sorted internal Wayback release records (includes metadata_layer_url)."""
    _, release_list, _ = _load_catalog_and_releases()
    return release_list


def get_wayback_release_map() -> dict[int, dict[str, Any]]:
    """Return ``release_num -> record`` map (includes metadata_layer_url)."""
    _, _, release_map = _load_catalog_and_releases()
    return release_map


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
