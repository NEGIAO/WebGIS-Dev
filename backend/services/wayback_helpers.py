"""ESRI Wayback 纯函数辅助模块：严格 URL 白名单、Web Mercator 数学、元数据解析与跳链计算。"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

from scripts.fetch_wayback_layers import TILE_SCHEME

WAYBACK_MAX_ZOOM = 23
WEB_MERCATOR_MAX_LAT = 85.05112877980659
ARCGIS_BUNDLE_SIZE = 128
MAX_TILEMAP_BLOCK_DIM = 32
MAX_AOI_TILEMAP_BLOCKS = 4
MAX_AOI_SAMPLE_TILES = 9
MAX_ENUMERATED_VIEWPORT_TILES = 4096


# ─── 严格 URL 白名单校验（参考 GEHi egress/allowlist.rs） ───

def _validate_base_https_url(raw_url: str) -> tuple[str, str, str]:
    if (
        not raw_url
        or not raw_url.isascii()
        or any(ord(ch) < 32 or ch.isspace() for ch in raw_url)
        or "#" in raw_url
        or "@" in raw_url
        or "\\" in raw_url
        or not raw_url.startswith("https://")
    ):
        raise ValueError(f"Blocked non-canonical Wayback URL: {raw_url}")
    after_scheme = raw_url[len("https://"):]
    if "//" in after_scheme or "/." in after_scheme:
        raise ValueError(f"Blocked non-canonical path segments: {raw_url}")
    parsed = urlsplit(raw_url)
    if parsed.scheme != "https" or parsed.username or parsed.password or parsed.fragment:
        raise ValueError(f"Blocked invalid URL components: {raw_url}")
    if parsed.port not in (None, 443):
        raise ValueError(f"Blocked non-443 port: {raw_url}")
    return (parsed.hostname or "").lower(), parsed.path, parsed.query


def _is_uint(text: str, positive: bool = False) -> bool:
    if not text or not text.isdigit():
        return False
    if len(text) > 1 and text.startswith("0"):
        return False
    val = int(text)
    return val > 0 if positive else val >= 0


def validate_wayback_tilemap_url(raw_url: str) -> str:
    """校验并返回合法的 Esri Wayback tilemap HTTPS URL。"""
    if "%" in raw_url:
        raise ValueError(f"Percent-encoding rejected in tilemap URL: {raw_url}")
    host, path, query = _validate_base_https_url(raw_url)
    if host != "wayback.maptiles.arcgis.com":
        raise ValueError(f"Disallowed tilemap host: {host}")
    prefix = "/arcgis/rest/services/World_Imagery/MapServer/tilemap/"
    if not path.startswith(prefix):
        raise ValueError(f"Disallowed tilemap path: {path}")
    if query and query != "f=json":
        raise ValueError(f"Disallowed tilemap query: {query}")
    parts = path[len(prefix):].split("/")
    if len(parts) not in (4, 6):
        raise ValueError(f"Invalid tilemap segments count: {len(parts)}")
    if not _is_uint(parts[0], positive=True):
        raise ValueError("Invalid tilemap release_num")
    if not _is_uint(parts[1]) or int(parts[1]) > WAYBACK_MAX_ZOOM:
        raise ValueError("Invalid tilemap zoom")
    if not _is_uint(parts[2]) or not _is_uint(parts[3]):
        raise ValueError("Invalid tilemap x/y")
    if len(parts) == 6:
        if not _is_uint(parts[4], positive=True) or not _is_uint(parts[5], positive=True):
            raise ValueError("Invalid tilemap block dimensions")
        if int(parts[4]) > 64 or int(parts[5]) > 64:
            raise ValueError("Tilemap block dimensions exceed 64")
    return raw_url


def validate_wayback_metadata_url(raw_url: str) -> str:
    """校验并返回合法的 Esri Wayback metadataLayerUrl query URL。"""
    host, path, _ = _validate_base_https_url(raw_url)
    if "%" in path:
        raise ValueError(f"Percent-encoding rejected in metadata path: {path}")
    if host != "metadata.maptiles.arcgis.com":
        raise ValueError(f"Disallowed metadata host: {host}")
    prefix = "/arcgis/rest/services/World_Imagery_Metadata_"
    if not path.startswith(prefix):
        raise ValueError(f"Disallowed metadata path: {path}")
    rest = path[len(prefix):]
    if "/" not in rest:
        raise ValueError("Malformed metadata service path")
    suffix, after = rest.split("/", 1)
    if not suffix or not all(ch.isalnum() or ch == "_" for ch in suffix):
        raise ValueError("Invalid metadata service suffix")
    if not after.startswith("MapServer/"):
        raise ValueError("Metadata path must target MapServer")
    parts = after[len("MapServer/"):].split("/")
    if len(parts) != 2 or parts[1] != "query" or not _is_uint(parts[0]):
        raise ValueError("Metadata path must be MapServer/{layer_id}/query")
    return raw_url


# ─── Web Mercator 瓦片数学 ───

def lon_lat_to_xyz(lon: float, lat: float, z: int) -> tuple[int, int]:
    """WGS84 经纬度转标准 Web Mercator XYZ (x, y)。"""
    if not (0 <= z <= WAYBACK_MAX_ZOOM):
        raise ValueError(f"zoom must be within 0..{WAYBACK_MAX_ZOOM}")
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise ValueError("coordinates must be finite")
    if abs(lon) > 180.0 or abs(lat) > 90.0:
        raise ValueError("coordinates out of WGS84 bounds")
    n = 1 << z
    lat_c = max(-WEB_MERCATOR_MAX_LAT, min(WEB_MERCATOR_MAX_LAT, lat))
    x = int(math.floor((lon + 180.0) / 360.0 * n))
    lat_rad = math.radians(lat_c)
    y = int(
        math.floor(
            (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n
        )
    )
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def xyz_tile_center_lon_lat(z: int, x: int, y: int) -> tuple[float, float]:
    """标准 XYZ 瓦片中心点 WGS84 (lon, lat)。"""
    n = 1 << z
    lon = ((x + 0.5) / n) * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y + 0.5) / n))))
    return lon, lat


def bbox_to_xyz_tiles(
    west: float, south: float, east: float, north: float, z: int,
    max_tiles: int = MAX_ENUMERATED_VIEWPORT_TILES,
) -> list[tuple[int, int]]:
    """计算 bbox 在层级 z 覆盖的 XYZ 瓦片列表 [(x, y), ...]。"""
    if not (0 <= z <= WAYBACK_MAX_ZOOM):
        raise ValueError(f"zoom must be within 0..{WAYBACK_MAX_ZOOM}")
    if not all(math.isfinite(v) for v in (west, south, east, north)):
        raise ValueError("bbox values must be finite")
    if abs(west) > 180.0 or abs(east) > 180.0 or abs(south) > 90.0 or abs(north) > 90.0:
        raise ValueError("bbox out of WGS84 bounds")
    if south >= north or west >= east:
        raise ValueError("bbox must satisfy west < east and south < north")

    x0, y0 = lon_lat_to_xyz(west, north, z)
    x1, y1 = lon_lat_to_xyz(east, south, z)
    total = (x1 - x0 + 1) * (y1 - y0 + 1)
    if total > max_tiles:
        raise ValueError(
            f"viewport requires {total} tiles at zoom {z}, exceeding limit {max_tiles}"
        )
    return [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]


def build_aoi_tilemap_blocks(
    z: int, tiles: list[tuple[int, int]]
) -> list[tuple[int, int, int, int]] | None:
    """按 ArcGIS 128×128 bundle 边界与 MAX_TILEMAP_BLOCK_DIM=32 切分 2D tilemap 块。

    返回 ``[(top_y, left_x, width, height), ...]``；单瓦片或超出 4 块时返回 ``None``。
    """
    if len(tiles) <= 1:
        return None
    min_x = min(t[0] for t in tiles)
    max_x = max(t[0] for t in tiles)
    min_y = min(t[1] for t in tiles)
    max_y = max(t[1] for t in tiles)

    def split_spans(start: int, end: int) -> list[tuple[int, int]]:
        spans: list[tuple[int, int]] = []
        cur = start
        while cur <= end:
            bundle_end = ((cur // ARCGIS_BUNDLE_SIZE) + 1) * ARCGIS_BUNDLE_SIZE - 1
            seg_end = min(end, bundle_end, cur + MAX_TILEMAP_BLOCK_DIM - 1)
            spans.append((cur, seg_end - cur + 1))
            cur = seg_end + 1
        return spans

    y_spans = split_spans(min_y, max_y)
    x_spans = split_spans(min_x, max_x)
    if not y_spans or not x_spans or len(y_spans) * len(x_spans) > MAX_AOI_TILEMAP_BLOCKS:
        return None
    return [
        (top, left, width, height)
        for top, height in y_spans
        for left, width in x_spans
    ]


def select_representative_tiles(
    tiles: list[tuple[int, int]], max_samples: int = MAX_AOI_SAMPLE_TILES
) -> list[tuple[int, int]]:
    """从瓦片列表中均匀抽样最多 ``max_samples`` 个代表瓦片。"""
    if len(tiles) <= max_samples:
        return list(tiles)
    picked: list[tuple[int, int]] = []
    seen: set[tuple[int, int]] = set()
    step = (len(tiles) - 1) / float(max_samples - 1)
    for i in range(max_samples):
        idx = min(len(tiles) - 1, round(i * step))
        t = tiles[idx]
        if t not in seen:
            seen.add(t)
            picked.append(t)
    return picked


# ─── 真实拍摄日期与传感器元数据解析 ───

def parse_esri_capture_date(attrs: dict[str, Any]) -> str | None:
    """从 Esri 元数据属性解析真实拍摄日期 YYYY-MM-DD（优先 SRC_DATE，回退 SRC_DATE2）。"""
    raw_src = attrs.get("SRC_DATE")
    if raw_src is not None:
        digits = "".join(ch for ch in str(raw_src) if ch.isdigit())
        if len(digits) == 8:
            try:
                year, month, day = int(digits[0:4]), int(digits[4:6]), int(digits[6:8])
                if 1970 <= year <= 2100:
                    return datetime(year, month, day).strftime("%Y-%m-%d")
            except ValueError:
                pass
    raw_ms = attrs.get("SRC_DATE2")
    if isinstance(raw_ms, (int, float)) and math.isfinite(raw_ms):
        try:
            dt = datetime.fromtimestamp(float(raw_ms) / 1000.0, tz=timezone.utc)
            return dt.strftime("%Y-%m-%d")
        except (OSError, OverflowError, ValueError):
            pass
    return None


def parse_wayback_metadata_payload(doc: dict[str, Any] | None) -> dict[str, Any] | None:
    """解析 ArcGIS metadataLayerUrl query 返回 JSON。"""
    if not isinstance(doc, dict):
        return None
    features = doc.get("features")
    if not isinstance(features, list) or not features:
        return None
    first = features[0]
    attrs = first.get("attributes") if isinstance(first, dict) else None
    if not isinstance(attrs, dict):
        return None

    capture_date = parse_esri_capture_date(attrs)
    nice_desc = str(attrs.get("NICE_DESC") or "").strip()
    nice_name = str(attrs.get("NICE_NAME") or "").strip()
    src_desc = str(attrs.get("SRC_DESC") or "").strip()

    parts: list[str] = []
    if nice_desc:
        parts.append(nice_desc)
    if nice_name and not any(p.lower() == nice_name.lower() for p in parts):
        parts.append(nice_name)
    provider = " / ".join(parts) if parts else None
    if src_desc:
        provider = f"{provider} ({src_desc})" if provider else src_desc

    def _positive_float(val: Any) -> float | None:
        try:
            num = float(val)
        except (TypeError, ValueError):
            return None
        return round(num, 3) if math.isfinite(num) and num > 0 else None

    resolution_m = _positive_float(attrs.get("SRC_RES"))
    accuracy_m = _positive_float(attrs.get("SRC_ACC"))

    if capture_date is None and provider is None and resolution_m is None and accuracy_m is None:
        return None
    return {
        "capture_date": capture_date,
        "provider": provider,
        "resolution_m": resolution_m,
        "accuracy_m": accuracy_m,
    }


# ─── 跳链步进与分段纯函数 ───

def eval_tilemap_step(
    index_by_num: dict[int, int], idx: int, resp: dict[str, Any]
) -> tuple[int | None, int]:
    """根据单瓦片 tilemap 响应计算命中的发布索引与下一个待探测索引。"""
    data = resp.get("data") or []
    has_tile = bool(data) and data[0] == 1
    select = resp.get("select") or []
    if select and str(select[0]).isdigit():
        sel_idx = index_by_num.get(int(select[0]))
        discovered = sel_idx if has_tile else None
        next_idx = (sel_idx + 1) if (sel_idx is not None and sel_idx >= idx) else (idx + 1)
        return discovered, next_idx
    return (idx if has_tile else None), idx + 1


def eval_tilemap_block_step(
    index_by_num: dict[int, int],
    idx: int,
    resp: dict[str, Any],
    aoi_tiles: set[tuple[int, int]],
) -> tuple[list[tuple[int, tuple[int, int]]], int]:
    """根据 2D tilemap 块响应提取命中变更并计算下一个待探测索引（-1 表示可终止）。"""
    loc = resp["location"]
    left = int(loc["left"])
    top = int(loc["top"])
    w = int(loc["width"])
    h = int(loc["height"])
    data = resp["data"]
    select = resp.get("select") or []

    discovered: list[tuple[int, tuple[int, int]]] = []
    earliest_sel_idx: int | None = None

    for dy in range(h):
        for dx in range(w):
            tile = (left + dx, top + dy)
            if tile not in aoi_tiles:
                continue
            flat = dy * w + dx
            has_tile = flat < len(data) and data[flat] == 1
            if flat < len(select) and str(select[flat]).isdigit():
                sel_num = int(select[flat])
                if sel_num == 0 and not has_tile:
                    continue
                sel_idx = index_by_num.get(sel_num)
                if sel_idx is not None:
                    if has_tile:
                        discovered.append((sel_idx, tile))
                    clamped = max(sel_idx, idx)
                    earliest_sel_idx = (
                        clamped if earliest_sel_idx is None else min(earliest_sel_idx, clamped)
                    )
                else:
                    earliest_sel_idx = idx
            elif has_tile:
                discovered.append((idx, tile))
                earliest_sel_idx = idx

    next_idx = (earliest_sel_idx + 1) if earliest_sel_idx is not None else -1
    return discovered, next_idx


def partition_remaining_segments(
    n: int, anchors: list[int], anchor_next: list[int]
) -> list[tuple[int, int]]:
    """根据首轮锚点跳跃结果划分剩余不相交的探测区间。"""
    segments: list[tuple[int, int]] = []
    max_covered = 0
    for slot, next_idx in enumerate(anchor_next):
        seg_end = anchors[slot + 1] if slot + 1 < len(anchors) else n
        seg_start = max(next_idx, max_covered)
        max_covered = max(max_covered, next_idx)
        if seg_start < seg_end:
            segments.append((seg_start, seg_end))
    return segments


def format_release_change(
    release: dict[str, Any],
    changed_tiles: int | None = None,
    sampled_tiles: int | None = None,
) -> dict[str, Any]:
    """序列化单条变更期数记录。"""
    item: dict[str, Any] = {
        "id": f"esri-wayback-{release['layer_id']}",
        "layer_id": release["layer_id"],
        "release_num": release["release_num"],
        "date": release["date"],
        "code": release.get("code", ""),
        "name": release.get("name", ""),
        "tile_url_template": release.get("tile_url_template", ""),
        "tile_scheme": TILE_SCHEME,
        "has_metadata": bool(release.get("metadata_layer_url")),
    }
    if changed_tiles is not None and sampled_tiles is not None:
        item["changed_tiles"] = changed_tiles
        item["sampled_tiles"] = sampled_tiles
        item["coverage_ratio"] = round(changed_tiles / float(max(1, sampled_tiles)), 4)
    return item
