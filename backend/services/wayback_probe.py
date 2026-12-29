"""ESRI World Imagery Wayback 公开元数据探测服务（借鉴 GEHi）。

仅访问官方公开 JSON 元数据端点（不中转瓦片、不使用代理池）：
- ``tilemap`` 单瓦片 canonical release 与并行推测分段跳链
- ``tilemap`` 2D bundle 对齐块探测与视口变更覆盖率
- ``metadataLayerUrl/{layer_id}/query`` 真实卫星拍摄日期、来源、分辨率与精度
"""

from __future__ import annotations

import asyncio
import logging
import time
import weakref
from collections import OrderedDict
from typing import Any, Awaitable, Callable

import httpx

from scripts.fetch_wayback_layers import (
    WAYBACK_TILEMAP_BASE_URL,
    normalize_wayback_url,
)
from services.wayback_helpers import (
    MAX_AOI_SAMPLE_TILES,
    WAYBACK_MAX_ZOOM,
    bbox_to_xyz_tiles,
    build_aoi_tilemap_blocks,
    eval_tilemap_block_step,
    eval_tilemap_step,
    format_release_change,
    lon_lat_to_xyz,
    parse_esri_capture_date,
    parse_wayback_metadata_payload,
    partition_remaining_segments,
    select_representative_tiles,
    validate_wayback_metadata_url,
    validate_wayback_tilemap_url,
    xyz_tile_center_lon_lat,
)

__all__ = [
    "WAYBACK_MAX_ZOOM",
    "build_aoi_tilemap_blocks",
    "clear_probe_caches",
    "lon_lat_to_xyz",
    "parse_esri_capture_date",
    "parse_wayback_metadata_payload",
    "query_point_metadata",
    "query_tile_changes",
    "query_viewport_changes",
    "resolve_tile_info",
    "validate_wayback_metadata_url",
    "validate_wayback_tilemap_url",
    "xyz_tile_center_lon_lat",
]

logger = logging.getLogger(__name__)

MAX_CONCURRENT_TILEMAP_PROBES = 12
PARALLEL_SKIP_CHAIN_MIN_RELEASES = 9
PARALLEL_SKIP_CHAIN_MAX_SEGMENTS = 6

TILEMAP_TIMEOUT_SECONDS = 6.0
METADATA_TIMEOUT_SECONDS = 4.0

_POSITIVE_TTL_SECONDS = 6 * 3600.0
_NEGATIVE_TTL_SECONDS = 600.0
_CHANGES_TTL_SECONDS = 3600.0
_MAX_CACHE_ENTRIES = 2048

_USER_AGENT = "WebGIS-Dev/Wayback-Metadata-Probe"


class _BoundedTtlCache:
    """进程内有界 LRU+TTL 缓存（仅在事件循环线程内访问）。"""

    def __init__(self, max_entries: int = _MAX_CACHE_ENTRIES) -> None:
        self._max_entries = max_entries
        self._store: OrderedDict[str, tuple[float, Any]] = OrderedDict()

    def get(self, key: str) -> tuple[bool, Any]:
        item = self._store.get(key)
        if item is None:
            return False, None
        expires_at, value = item
        if time.monotonic() >= expires_at:
            self._store.pop(key, None)
            return False, None
        self._store.move_to_end(key)
        return True, value

    def set(self, key: str, value: Any, ttl_seconds: float) -> None:
        if ttl_seconds <= 0:
            return
        self._store[key] = (time.monotonic() + ttl_seconds, value)
        self._store.move_to_end(key)
        while len(self._store) > self._max_entries:
            self._store.popitem(last=False)

    def clear(self) -> None:
        self._store.clear()


_tilemap_cache = _BoundedTtlCache(max_entries=2048)
_metadata_cache = _BoundedTtlCache(max_entries=1024)
_changes_cache = _BoundedTtlCache(max_entries=512)
_inflight: dict[str, asyncio.Future[Any]] = {}
MAX_GLOBAL_WAYBACK_PROBES = 12
_global_probe_semaphores: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    weakref.WeakKeyDictionary()
)


def _get_global_probe_semaphore() -> asyncio.Semaphore:
    """按事件循环复用全局 Wayback 探测信号量，防止采样模式并发放大挤占共享连接池。"""
    loop = asyncio.get_running_loop()
    sem = _global_probe_semaphores.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(MAX_GLOBAL_WAYBACK_PROBES)
        _global_probe_semaphores[loop] = sem
    return sem


def _consume_future_exception(fut: asyncio.Future[Any]) -> None:
    if not fut.cancelled():
        fut.exception()


def clear_probe_caches() -> None:
    """清空探测缓存与在途映射（仅供测试/维护使用）。"""
    _tilemap_cache.clear()
    _metadata_cache.clear()
    _changes_cache.clear()
    _inflight.clear()


async def _singleflight(key: str, factory: Callable[[], Awaitable[Any]]) -> Any:
    existing = _inflight.get(key)
    if existing is not None:
        return await asyncio.shield(existing)
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[Any] = loop.create_future()
    fut.add_done_callback(_consume_future_exception)
    _inflight[key] = fut
    try:
        result = await factory()
        if not fut.done():
            fut.set_result(result)
        return result
    except BaseException as exc:
        if not fut.done():
            fut.set_exception(exc)
        raise
    finally:
        if _inflight.get(key) is fut:
            _inflight.pop(key, None)


async def _get_json(
    http_client: httpx.AsyncClient, url: str, timeout_seconds: float
) -> tuple[int, dict[str, Any] | None]:
    resp = await http_client.get(
        url,
        timeout=timeout_seconds,
        headers={"User-Agent": _USER_AGENT, "Accept": "application/json"},
    )
    if resp.status_code == 404:
        return 404, None
    resp.raise_for_status()
    data = resp.json()
    return resp.status_code, data if isinstance(data, dict) else None


async def fetch_tilemap_entry(
    http_client: httpx.AsyncClient, release_num: int, z: int, x: int, y: int
) -> dict[str, Any]:
    """查询单瓦片 tilemap（带 Single-Flight + 有界 TTL 缓存）。"""
    cache_key = f"tm:{release_num}/{z}/{y}/{x}"
    hit, value = _tilemap_cache.get(cache_key)
    if hit:
        return value

    url = validate_wayback_tilemap_url(f"{WAYBACK_TILEMAP_BASE_URL}/{release_num}/{z}/{y}/{x}")

    async def _load() -> dict[str, Any]:
        hit2, val2 = _tilemap_cache.get(cache_key)
        if hit2:
            return val2
        status, payload = await _get_json(http_client, url, TILEMAP_TIMEOUT_SECONDS)
        if status == 404 or payload is None:
            miss = {"data": [0], "select": [], "http_status": status}
            _tilemap_cache.set(cache_key, miss, _NEGATIVE_TTL_SECONDS)
            return miss
        normalized = {
            "data": payload.get("data") if isinstance(payload.get("data"), list) else [],
            "select": payload.get("select") if isinstance(payload.get("select"), list) else [],
            "location": payload.get("location") if isinstance(payload.get("location"), dict) else None,
            "http_status": status,
        }
        _tilemap_cache.set(cache_key, normalized, _POSITIVE_TTL_SECONDS)
        return normalized

    return await _singleflight(cache_key, _load)


async def fetch_tilemap_block(
    http_client: httpx.AsyncClient,
    release_num: int,
    z: int,
    top: int,
    left: int,
    width: int,
    height: int,
) -> dict[str, Any] | None:
    """查询 2D tilemap 块；上游不支持或异常时返回 None 以便平滑回退 1×1 采样。"""
    cache_key = f"tmb:{release_num}/{z}/{top}/{left}/{width}/{height}"
    hit, value = _tilemap_cache.get(cache_key)
    if hit:
        return value

    url = validate_wayback_tilemap_url(
        f"{WAYBACK_TILEMAP_BASE_URL}/{release_num}/{z}/{top}/{left}/{width}/{height}"
    )

    async def _load() -> dict[str, Any] | None:
        hit2, val2 = _tilemap_cache.get(cache_key)
        if hit2:
            return val2
        try:
            status, payload = await _get_json(http_client, url, TILEMAP_TIMEOUT_SECONDS)
        except Exception as exc:
            logger.debug("Wayback block tilemap fallback (%s): %s", cache_key, exc)
            return None
        if status == 404 or payload is None:
            return None
        loc = payload.get("location")
        data = payload.get("data")
        if not isinstance(loc, dict) or not isinstance(data, list):
            return None
        w = int(loc.get("width") or 0)
        h = int(loc.get("height") or 0)
        if w <= 0 or h <= 0 or len(data) < w * h:
            return None
        normalized = {
            "location": {
                "left": int(loc.get("left") or 0),
                "top": int(loc.get("top") or 0),
                "width": w,
                "height": h,
            },
            "data": data,
            "select": payload.get("select") if isinstance(payload.get("select"), list) else [],
        }
        _tilemap_cache.set(cache_key, normalized, _POSITIVE_TTL_SECONDS)
        return normalized

    return await _singleflight(cache_key, _load)


async def query_point_metadata(
    http_client: httpx.AsyncClient,
    release: dict[str, Any],
    lon: float,
    lat: float,
    z: int,
) -> dict[str, Any] | None:
    """Best-effort 查询某期在 (lon, lat, z) 的真实卫星拍摄元数据（带缓存）。"""
    base_url = normalize_wayback_url(release.get("metadata_layer_url") or "").rstrip("/")
    if not base_url:
        return None
    clamped_z = max(0, min(WAYBACK_MAX_ZOOM, int(z)))
    layer_id = min(max(0, 23 - clamped_z), 13)
    tx, ty = lon_lat_to_xyz(lon, lat, clamped_z)
    release_num = int(release["release_num"])
    cache_key = f"meta:{release_num}:{layer_id}:{tx}/{ty}"
    hit, value = _metadata_cache.get(cache_key)
    if hit:
        return value

    query_url = (
        f"{base_url}/{layer_id}/query"
        f"?geometry={lon:.6f},{lat:.6f}"
        "&geometryType=esriGeometryPoint"
        "&inSR=4326"
        "&spatialRel=esriSpatialRelIntersects"
        "&outFields=SRC_DATE,SRC_DATE2,SRC_RES,SRC_ACC,NICE_NAME,NICE_DESC,SRC_DESC"
        "&returnGeometry=false&f=json"
    )
    try:
        validated_url = validate_wayback_metadata_url(query_url)
    except ValueError as exc:
        logger.warning("Skipping invalid Wayback metadataLayerUrl: %s", exc)
        return None

    async def _load() -> dict[str, Any] | None:
        hit2, val2 = _metadata_cache.get(cache_key)
        if hit2:
            return val2
        try:
            status, payload = await _get_json(http_client, validated_url, METADATA_TIMEOUT_SECONDS)
        except Exception as exc:
            logger.debug("Wayback metadata query failed (%s): %s", cache_key, exc)
            return None
        if status == 404 or payload is None:
            _metadata_cache.set(cache_key, None, _NEGATIVE_TTL_SECONDS)
            return None
        parsed = parse_wayback_metadata_payload(payload)
        _metadata_cache.set(
            cache_key,
            parsed,
            _POSITIVE_TTL_SECONDS if parsed is not None else _NEGATIVE_TTL_SECONDS,
        )
        return parsed

    return await _singleflight(cache_key, _load)


async def resolve_tile_info(
    http_client: httpx.AsyncClient,
    release_map: dict[int, dict[str, Any]],
    release_num: int,
    z: int,
    x: int,
    y: int,
) -> dict[str, Any]:
    """探测指定瓦片的 canonical release 与真实拍摄元数据。"""
    resp = await fetch_tilemap_entry(http_client, release_num, z, x, y)
    has_tile = bool(resp.get("data")) and resp["data"][0] == 1
    select = resp.get("select") or []
    selected = int(select[0]) if select and str(select[0]).isdigit() else None
    canonical_num = selected if (has_tile and selected) else (release_num if has_tile else None)

    req_release = release_map.get(release_num)
    canon_release = release_map.get(canonical_num) if canonical_num is not None else None
    lon, lat = xyz_tile_center_lon_lat(z, x, y)

    metadata: dict[str, Any] | None = None
    if has_tile and canon_release is not None:
        metadata = await query_point_metadata(http_client, canon_release, lon, lat, z)
    elif has_tile and req_release is not None:
        metadata = await query_point_metadata(http_client, req_release, lon, lat, z)

    return {
        "release": str(release_num),
        "canonical_release": str(canonical_num) if canonical_num is not None else None,
        "exists": has_tile,
        "status": 200 if has_tile else 404,
        "release_date": req_release["date"] if req_release else None,
        "canonical_date": canon_release["date"] if canon_release else None,
        "canonical_code": canon_release["code"] if canon_release else None,
        "changed_in_release": (canonical_num == release_num) if canonical_num is not None else None,
        "tile": {"z": z, "x": x, "y": y, "lon": round(lon, 6), "lat": round(lat, 6)},
        "metadata": metadata,
        "source": "tilemap",
    }


async def _walk_tilemap_segment(
    http_client: httpx.AsyncClient,
    releases: list[dict[str, Any]],
    index_by_num: dict[int, int],
    z: int,
    x: int,
    y: int,
    seg_start: int,
    seg_end: int,
    sem: asyncio.Semaphore,
) -> tuple[list[int], int]:
    discovered: list[int] = []
    probes = 0
    idx = seg_start
    while idx < seg_end:
        rel_num = int(releases[idx]["release_num"])
        async with sem:
            resp = await fetch_tilemap_entry(http_client, rel_num, z, x, y)
        probes += 1
        found, next_idx = eval_tilemap_step(index_by_num, idx, resp)
        if found is not None:
            discovered.append(found)
        if next_idx <= idx:
            break
        idx = next_idx
    return discovered, probes


async def query_tile_changes(
    http_client: httpx.AsyncClient,
    releases: list[dict[str, Any]],
    z: int,
    x: int,
    y: int,
    sem: asyncio.Semaphore | None = None,
) -> dict[str, Any]:
    """返回指定瓦片真正发生影像更新的 Wayback 期数列表（并行推测分段跳链）。"""
    lon, lat = xyz_tile_center_lon_lat(z, x, y)
    if not releases:
        return {
            "tile": {"z": z, "x": x, "y": y, "lon": round(lon, 6), "lat": round(lat, 6)},
            "total_releases": 0,
            "changed_count": 0,
            "probe_requests": 0,
            "changes": [],
        }

    latest_num = int(releases[0]["release_num"])
    cache_key = f"chg:{latest_num}:{z}/{y}/{x}"
    index_by_num = {int(r["release_num"]): i for i, r in enumerate(releases)}

    hit, cached_nums = _changes_cache.get(cache_key)
    if hit:
        changed = [
            format_release_change(releases[index_by_num[num]])
            for num in cached_nums
            if num in index_by_num
        ]
        return {
            "tile": {"z": z, "x": x, "y": y, "lon": round(lon, 6), "lat": round(lat, 6)},
            "total_releases": len(releases),
            "changed_count": len(changed),
            "probe_requests": 0,
            "cached": True,
            "changes": changed,
        }

    n = len(releases)
    if sem is None:
        sem = _get_global_probe_semaphore()
    discovered_indices: list[int] = []
    probe_requests = 0

    if z >= 18:
        head = await fetch_tilemap_entry(http_client, latest_num, z, x, y)
        probe_requests += 1
        head_data = head.get("data") or []
        head_select = head.get("select") or []
        has_tile = bool(head_data) and head_data[0] == 1
        has_sel = bool(head_select) and str(head_select[0]).isdigit() and int(head_select[0]) != 0
        if not has_tile and not has_sel:
            _changes_cache.set(cache_key, [], _CHANGES_TTL_SECONDS)
            return {
                "tile": {"z": z, "x": x, "y": y, "lon": round(lon, 6), "lat": round(lat, 6)},
                "total_releases": n,
                "changed_count": 0,
                "probe_requests": probe_requests,
                "cached": False,
                "changes": [],
            }

    if n < PARALLEL_SKIP_CHAIN_MIN_RELEASES:
        found, probes = await _walk_tilemap_segment(
            http_client, releases, index_by_num, z, x, y, 0, n, sem
        )
        discovered_indices.extend(found)
        probe_requests += probes
    else:
        num_anchors = max(2, min(PARALLEL_SKIP_CHAIN_MAX_SEGMENTS, n // 4))
        anchors = [i * n // num_anchors for i in range(num_anchors)]

        async def _probe_anchor(slot: int, a_idx: int) -> tuple[int, int, dict[str, Any]]:
            rel_num = int(releases[a_idx]["release_num"])
            async with sem:
                resp = await fetch_tilemap_entry(http_client, rel_num, z, x, y)
            return slot, a_idx, resp

        anchor_results = await asyncio.gather(
            *[_probe_anchor(slot, a_idx) for slot, a_idx in enumerate(anchors)]
        )
        probe_requests += len(anchors)
        anchor_next = [n] * num_anchors
        for slot, a_idx, resp in anchor_results:
            found_idx, next_idx = eval_tilemap_step(index_by_num, a_idx, resp)
            if found_idx is not None:
                discovered_indices.append(found_idx)
            anchor_next[slot] = next_idx

        segments = partition_remaining_segments(n, anchors, anchor_next)
        if segments:
            seg_results = await asyncio.gather(
                *[
                    _walk_tilemap_segment(
                        http_client, releases, index_by_num, z, x, y, s, e, sem
                    )
                    for s, e in segments
                ]
            )
            for seg_found, seg_probes in seg_results:
                discovered_indices.extend(seg_found)
                probe_requests += seg_probes

    unique_indices = sorted(set(discovered_indices))
    changed_releases = [releases[i] for i in unique_indices]
    changed_nums = [int(r["release_num"]) for r in changed_releases]
    _changes_cache.set(cache_key, changed_nums, _CHANGES_TTL_SECONDS)

    return {
        "tile": {"z": z, "x": x, "y": y, "lon": round(lon, 6), "lat": round(lat, 6)},
        "total_releases": n,
        "changed_count": len(changed_releases),
        "probe_requests": probe_requests,
        "cached": False,
        "changes": [format_release_change(r) for r in changed_releases],
    }


async def _walk_tilemap_block_segment(
    http_client: httpx.AsyncClient,
    releases: list[dict[str, Any]],
    index_by_num: dict[int, int],
    z: int,
    block: tuple[int, int, int, int],
    aoi_tiles: set[tuple[int, int]],
    seg_start: int,
    seg_end: int,
    sem: asyncio.Semaphore,
) -> list[tuple[int, tuple[int, int]]] | None:
    top, left, width, height = block
    discovered: list[tuple[int, tuple[int, int]]] = []
    idx = seg_start
    while idx < seg_end:
        rel_num = int(releases[idx]["release_num"])
        async with sem:
            resp = await fetch_tilemap_block(http_client, rel_num, z, top, left, width, height)
        if resp is None:
            return None
        found, next_idx = eval_tilemap_block_step(index_by_num, idx, resp, aoi_tiles)
        discovered.extend(found)
        if next_idx < 0 or next_idx <= idx:
            break
        idx = next_idx
    return discovered


async def _query_block_changes(
    http_client: httpx.AsyncClient,
    releases: list[dict[str, Any]],
    index_by_num: dict[int, int],
    z: int,
    block: tuple[int, int, int, int],
    aoi_tiles: set[tuple[int, int]],
    sem: asyncio.Semaphore,
) -> list[tuple[int, tuple[int, int]]] | None:
    n = len(releases)
    if n == 0:
        return []
    if n < PARALLEL_SKIP_CHAIN_MIN_RELEASES:
        return await _walk_tilemap_block_segment(
            http_client, releases, index_by_num, z, block, aoi_tiles, 0, n, sem
        )

    top, left, width, height = block
    num_anchors = max(2, min(PARALLEL_SKIP_CHAIN_MAX_SEGMENTS, n // 4))
    anchors = [i * n // num_anchors for i in range(num_anchors)]

    async def _probe_anchor(slot: int, a_idx: int) -> tuple[int, int, dict[str, Any] | None]:
        rel_num = int(releases[a_idx]["release_num"])
        async with sem:
            resp = await fetch_tilemap_block(http_client, rel_num, z, top, left, width, height)
        return slot, a_idx, resp

    anchor_results = await asyncio.gather(
        *[_probe_anchor(slot, a_idx) for slot, a_idx in enumerate(anchors)]
    )
    discovered: list[tuple[int, tuple[int, int]]] = []
    anchor_next = [n] * num_anchors
    for slot, a_idx, resp in anchor_results:
        if resp is None:
            return None
        found, next_idx = eval_tilemap_block_step(index_by_num, a_idx, resp, aoi_tiles)
        discovered.extend(found)
        anchor_next[slot] = n if next_idx < 0 else min(next_idx, n)

    segments = partition_remaining_segments(n, anchors, anchor_next)
    if segments:
        seg_results = await asyncio.gather(
            *[
                _walk_tilemap_block_segment(
                    http_client, releases, index_by_num, z, block, aoi_tiles, s, e, sem
                )
                for s, e in segments
            ]
        )
        for seg_found in seg_results:
            if seg_found is None:
                return None
            discovered.extend(seg_found)
    return discovered


async def query_viewport_changes(
    http_client: httpx.AsyncClient,
    releases: list[dict[str, Any]],
    west: float,
    south: float,
    east: float,
    north: float,
    z: int,
) -> dict[str, Any]:
    """评估视口范围内各 Wayback 变更期数与瓦片覆盖率（优先 2D 块探测，失败/超界回退采样）。"""
    all_tiles = bbox_to_xyz_tiles(west, south, east, north, z)
    if not releases or not all_tiles:
        return {
            "z": z,
            "total_tiles": len(all_tiles),
            "sampled_tiles": 0,
            "total_releases": len(releases),
            "changed_count": 0,
            "mode": "empty",
            "changes": [],
        }

    index_by_num = {int(r["release_num"]): i for i, r in enumerate(releases)}
    sem = _get_global_probe_semaphore()
    blocks = build_aoi_tilemap_blocks(z, all_tiles)

    if blocks is not None:
        aoi_set = set(all_tiles)
        block_results = await asyncio.gather(
            *[
                _query_block_changes(http_client, releases, index_by_num, z, blk, aoi_set, sem)
                for blk in blocks
            ]
        )
        if all(res is not None for res in block_results):
            per_release_tiles: dict[int, set[tuple[int, int]]] = {}
            for res in block_results:
                for rel_idx, tile in res or []:
                    per_release_tiles.setdefault(rel_idx, set()).add(tile)
            changes = [
                format_release_change(
                    releases[rel_idx],
                    changed_tiles=len(tile_set),
                    sampled_tiles=len(all_tiles),
                )
                for rel_idx, tile_set in sorted(per_release_tiles.items())
            ]
            return {
                "z": z,
                "total_tiles": len(all_tiles),
                "sampled_tiles": len(all_tiles),
                "total_releases": len(releases),
                "changed_count": len(changes),
                "mode": "block",
                "changes": changes,
            }

    sampled = select_representative_tiles(all_tiles, MAX_AOI_SAMPLE_TILES)
    sample_results = await asyncio.gather(
        *[query_tile_changes(http_client, releases, z, tx, ty, sem=sem) for tx, ty in sampled]
    )
    counts: dict[int, tuple[dict[str, Any], int]] = {}
    for res in sample_results:
        for ch in res.get("changes") or []:
            rel_num = int(ch["release_num"])
            rel_idx = index_by_num.get(rel_num)
            if rel_idx is None:
                continue
            cur = counts.get(rel_idx)
            counts[rel_idx] = (releases[rel_idx], 1) if cur is None else (cur[0], cur[1] + 1)

    changes = [
        format_release_change(rel, changed_tiles=cnt, sampled_tiles=len(sampled))
        for _, (rel, cnt) in sorted(counts.items(), key=lambda item: item[0])
    ]
    return {
        "z": z,
        "total_tiles": len(all_tiles),
        "sampled_tiles": len(sampled),
        "total_releases": len(releases),
        "changed_count": len(changes),
        "mode": "sample",
        "changes": changes,
    }
