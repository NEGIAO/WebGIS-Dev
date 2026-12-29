"""ESRI Wayback historical-imagery metadata sync and persistence."""

from __future__ import annotations

import hashlib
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
_catalog_cache_etag: str = ""
_release_cache_list: list[dict[str, Any]] | None = None
_release_cache_map: dict[int, dict[str, Any]] | None = None


def _invalidate_catalog_cache() -> None:
    global _catalog_cache_value, _catalog_cache_etag, _catalog_cache_gen, _catalog_version, _release_cache_list, _release_cache_map
    with _catalog_cache_lock:
        _catalog_version += 1
        _catalog_cache_value = None
        _catalog_cache_etag = ""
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


def _compute_catalog_etag(catalog: dict[str, Any], version: int) -> str:
    layers = catalog.get("layers") or []
    first_id = str(layers[0].get("layer_id") or "") if layers else ""
    sync_status = str((catalog.get("sync") or {}).get("status") or "")
    fingerprint = f"{catalog.get('total', 0)}|{catalog.get('updated_at') or ''}|{sync_status}|{first_id}|{version}"
    return f'"{hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()[:16]}"'


def _load_catalog_and_releases() -> tuple[dict[str, Any], list[dict[str, Any]], dict[int, dict[str, Any]], str]:
    global _catalog_cache_gen, _catalog_cache_value, _catalog_cache_etag, _release_cache_list, _release_cache_map
    _ensure_storage_once()
    generation = auth_db_generation()
    with _catalog_cache_lock:
        if (
            _catalog_cache_value is not None
            and _release_cache_list is not None
            and _release_cache_map is not None
            and _catalog_cache_gen == generation
        ):
            return _catalog_cache_value, _release_cache_list, _release_cache_map, _catalog_cache_etag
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
    etag = _compute_catalog_etag(catalog, snapshot_version)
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
            _catalog_cache_etag = etag
            _release_cache_list = release_list
            _release_cache_map = release_map
    return catalog, release_list, release_map, etag


def get_wayback_catalog_cached_fast() -> tuple[dict[str, Any], str] | None:
    """纯内存读取已缓存的 Wayback 目录与 ETag（零线程池切换、零 DB 锁）。"""
    generation = auth_db_generation()
    with _catalog_cache_lock:
        if (
            _catalog_cache_value is not None
            and _catalog_cache_etag
            and _catalog_cache_gen == generation
        ):
            return _catalog_cache_value, _catalog_cache_etag
    return None


def get_wayback_catalog_with_etag() -> tuple[dict[str, Any], str]:
    """Read the cached catalog alongside its stable ETag."""
    catalog, _, _, etag = _load_catalog_and_releases()
    return catalog, etag


def get_wayback_catalog() -> dict[str, Any]:
    """Read the cached catalog (memory-cached per auth DB generation) without contacting ESRI."""
    catalog, _, _, _ = _load_catalog_and_releases()
    return catalog


def get_wayback_release_list() -> list[dict[str, Any]]:
    """Return descending-sorted internal Wayback release records (includes metadata_layer_url)."""
    _, release_list, _, _ = _load_catalog_and_releases()
    return release_list


def get_wayback_release_map() -> dict[int, dict[str, Any]]:
    """Return ``release_num -> record`` map (includes metadata_layer_url)."""
    _, _, release_map, _ = _load_catalog_and_releases()
    return release_map


def _should_skip_startup_wayback_sync(max_age_hours: float = 12.0) -> bool:
    """若上次成功同步距今 < 12h 且缓存非空，跳过启动期全表重刷。"""
    try:
        with get_auth_db_connection() as conn:
            row = conn.execute(
                """
                SELECT status, layer_count, last_success_at
                FROM historical_imagery_sync_state WHERE provider = ?
                """,
                (PROVIDER_ID,),
            ).fetchone()
        if not row:
            return False
        status_val = str(_row_get(row, "status", "") or "")
        layer_count = int(_row_get(row, "layer_count", 0) or 0)
        last_success_raw = str(_row_get(row, "last_success_at", "") or "").strip()
        if status_val != "success" or layer_count <= 0 or not last_success_raw:
            return False
        last_dt = datetime.fromisoformat(last_success_raw.replace("Z", "+00:00"))
        if last_dt.tzinfo is None:
            last_dt = last_dt.replace(tzinfo=_BEIJING_TZ)
        age_hours = (datetime.now(_BEIJING_TZ) - last_dt).total_seconds() / 3600.0
        return 0.0 <= age_hours < max_age_hours
    except Exception:
        return False


def _next_daily_sync_target(
    hour: int = 3,
    minute: int = 15,
    last_sync_date: Any = None,
) -> datetime:
    now = datetime.now(_BEIJING_TZ)
    target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if target <= now or (last_sync_date is not None and target.date() == last_sync_date):
        target = target + timedelta(days=1)
    return target


def _seconds_until_next_daily_sync(hour: int = 3, minute: int = 15) -> float:
    target = _next_daily_sync_target(hour, minute)
    return max(60.0, (target - datetime.now(_BEIJING_TZ)).total_seconds())


class _WaybackSchedulerHandle:
    """轻量 asyncio 调度句柄（兼容原 BackgroundScheduler 的 running / shutdown 接口）。"""

    def __init__(
        self,
        task: Any = None,
        stop_event: threading.Event | None = None,
        loop: Any = None,
    ):
        self._task = task
        self._stop_event = stop_event
        self._loop = loop
        self._stopped = False

    @property
    def running(self) -> bool:
        if self._stopped:
            return False
        if self._task is not None:
            if self._loop is not None and self._loop.is_closed():
                return False
            if self._task.done() or self._task.cancelling() > 0:
                return False
            return True
        if self._stop_event is not None:
            return not self._stop_event.is_set()
        return False

    def shutdown(self, wait: bool = False) -> None:  # noqa: ARG002
        import asyncio

        self._stopped = True
        if self._task is not None and not self._task.done():
            loop = self._loop
            if loop is not None and not loop.is_closed():
                try:
                    current_loop = asyncio.get_running_loop()
                except RuntimeError:
                    current_loop = None
                if current_loop is loop:
                    self._task.cancel()
                else:
                    try:
                        loop.call_soon_threadsafe(self._task.cancel)
                    except RuntimeError:
                        pass
            else:
                try:
                    self._task.cancel()
                except RuntimeError:
                    pass
        if self._stop_event is not None:
            self._stop_event.set()

    async def aclose(self) -> None:
        import asyncio

        self.shutdown(wait=False)
        if self._task is None or self._loop is None or self._loop.is_closed():
            return
        try:
            current_loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if current_loop is not self._loop:
            return
        try:
            await self._task
        except asyncio.CancelledError:
            pass


async def _wayback_sync_loop(startup_delay_seconds: float = 15.0) -> None:
    import asyncio

    last_sync_date = None
    try:
        skip_startup = await asyncio.to_thread(_should_skip_startup_wayback_sync, 12.0)
        if skip_startup:
            logger.info("Historical imagery cache fresh (<12h); skipping startup Wayback sync")
        else:
            await asyncio.sleep(startup_delay_seconds)
            try:
                await asyncio.to_thread(sync_wayback_layers)
                last_sync_date = datetime.now(_BEIJING_TZ).date()
            except Exception:
                logger.warning("Startup Wayback sync failed; will retry on daily schedule", exc_info=True)

        while True:
            target = _next_daily_sync_target(3, 15, last_sync_date=last_sync_date)
            while True:
                remaining = (target - datetime.now(_BEIJING_TZ)).total_seconds()
                if remaining <= 0.0:
                    break
                await asyncio.sleep(remaining)
            try:
                await asyncio.to_thread(sync_wayback_layers)
                last_sync_date = datetime.now(_BEIJING_TZ).date()
            except Exception:
                logger.warning("Daily Wayback sync failed", exc_info=True)
    except asyncio.CancelledError:
        raise


def start_historical_imagery_scheduler() -> Any:
    """Sync daily at 03:15 Beijing time and skip startup sync when cache is <12h fresh."""
    import asyncio

    global _scheduler
    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    if _scheduler and _scheduler.running:
        if current_loop is None or _scheduler._loop is current_loop or _scheduler._stop_event is not None:
            return _scheduler
        _scheduler.shutdown(wait=False)

    if current_loop is not None:
        task = current_loop.create_task(_wayback_sync_loop(15.0))
        _scheduler = _WaybackSchedulerHandle(task=task, loop=current_loop)
    else:
        stop_evt = threading.Event()

        def _thread_runner() -> None:
            last_sync_date = None
            if not _should_skip_startup_wayback_sync(12.0):
                if not stop_evt.wait(15.0):
                    try:
                        sync_wayback_layers()
                        last_sync_date = datetime.now(_BEIJING_TZ).date()
                    except Exception:
                        pass
            while not stop_evt.is_set():
                target = _next_daily_sync_target(3, 15, last_sync_date=last_sync_date)
                while not stop_evt.is_set():
                    remaining = (target - datetime.now(_BEIJING_TZ)).total_seconds()
                    if remaining <= 0.0:
                        break
                    if stop_evt.wait(remaining):
                        return
                try:
                    sync_wayback_layers()
                    last_sync_date = datetime.now(_BEIJING_TZ).date()
                except Exception:
                    pass

        th = threading.Thread(target=_thread_runner, daemon=True, name="wayback-sync-scheduler")
        th.start()
        _scheduler = _WaybackSchedulerHandle(stop_event=stop_evt)

    logger.info("Historical imagery scheduler started (lightweight asyncio, 03:15 Asia/Shanghai daily)")
    return _scheduler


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
